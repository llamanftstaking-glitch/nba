"""Owner process checks (0.10.0, D-044): `POST /process/check` (read-only computation; POST only because it takes a body)
and the owner's real-slip log (`/owner-slips`, append-only). Research and paper testing only: nothing here places, funds,
sizes or recommends a wager. See gizer/process.py and docs/research/PROCESS-CHECKS.md."""
from __future__ import annotations

from typing import Literal

from fastapi import Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import select

from . import process as PC
from .api import ApiError, api
from .db import OwnerSlip, OwnerSlipResult, session_scope
from .security import Principal, audit, client_ip, current_user, require_owner

MAX_OWNER_SLIPS = 2000


class CheckLeg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selection_id: int | None = Field(default=None, ge=1)
    market_observation_id: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _one(self):
        if (self.selection_id is None) == (self.market_observation_id is None):
            raise ValueError("each leg needs exactly one of selection_id or market_observation_id")
        return self


class ProcessCheckBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["props", "moneyline"]
    # up to 12 so that the "no 9+ legs" step can be reported rather than refused
    legs: list[CheckLeg] = Field(min_length=1, max_length=12)
    slip_size: int | None = Field(default=None, ge=1, le=12)
    bankroll: float | None = Field(default=None, gt=0, le=1e9)
    stake: float | None = Field(default=None, gt=0, le=1e9)
    other_slip_ids: list[int] = Field(default_factory=list, max_length=50)          # saved research slips (parlay_slips)
    other_owner_slip_ids: list[int] = Field(default_factory=list, max_length=50)    # logged owner slips (additive)


def run_check(body: ProcessCheckBody, owner: str | None) -> dict:
    with session_scope() as s:
        try:
            return PC.process_check(s, body, owner)
        except LookupError as e:
            raise ApiError(404, "not_found", str(e)) from e


@api.post("/process/check")
def process_check(body: ProcessCheckBody, p: Principal = Depends(current_user)):
    """Read-only: runs in a READ ONLY transaction and writes nothing (not even an audit row)."""
    return run_check(body, p.email)


# ---------------------------------------------------------------- owner slip log
class OwnerSlipLeg(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selection_id: int | None = Field(default=None, ge=1)
    market_observation_id: int | None = Field(default=None, ge=1)
    label: str | None = Field(default=None, max_length=160)
    player_id: int | None = Field(default=None, ge=1)
    game_id: str | None = Field(default=None, max_length=12)
    market: str | None = Field(default=None, max_length=24)
    side: Literal["over", "under", "home", "away"] | None = None
    line: float | None = Field(default=None, ge=-100, le=500)
    price_paid: int | None = Field(default=None, description="American odds paid for this leg, e.g. -120 or +150")
    book: str | None = Field(default=None, max_length=32)

    @field_validator("price_paid")
    @classmethod
    def _american(cls, v):
        if v is not None and (abs(v) < 100 or abs(v) > 100000):
            raise ValueError("price_paid is American odds: at most -100 or at least +100")
        return v

    @model_validator(mode="after")
    def _ref(self):
        if self.selection_id is not None and self.market_observation_id is not None:
            raise ValueError("give at most one of selection_id or market_observation_id")
        if self.selection_id is None and self.market_observation_id is None and not (self.game_id and self.market and self.side):
            raise ValueError("a leg needs a selection_id, a market_observation_id, or game_id + market + side")
        return self


class OwnerSlipBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["props", "moneyline"]
    book: str | None = Field(default=None, max_length=32)
    stake: float | None = Field(default=None, gt=0, le=1e9)
    bankroll: float | None = Field(default=None, gt=0, le=1e9)
    price: int | None = Field(default=None, description="American odds of the whole slip as paid")
    legs: list[OwnerSlipLeg] = Field(min_length=1, max_length=12)
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("price")
    @classmethod
    def _american(cls, v):
        if v is not None and (abs(v) < 100 or abs(v) > 1000000):
            raise ValueError("price is American odds: at most -100 or at least +100")
        return v


class TakeawayBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=4000)


@api.post("/owner-slips")
def owner_slip_create(body: OwnerSlipBody, request: Request, p: Principal = Depends(require_owner)):
    """Append the owner's own record of a slip placed elsewhere. GIZER places nothing; this is a log entry."""
    with session_scope() as s:
        from sqlalchemy import func
        n = s.scalar(select(func.count()).select_from(OwnerSlip).where(OwnerSlip.created_by == p.email)) or 0
        if n >= MAX_OWNER_SLIPS:
            raise ApiError(409, "not_allowed", f"At most {MAX_OWNER_SLIPS} logged slips.")
        try:
            x = PC.build_owner_slip(s, body, p.email)
        except LookupError as e:
            raise ApiError(404, "not_found", str(e)) from e
        except ValueError as e:
            raise ApiError(422, "invalid_request", str(e)) from e
        s.add(x)
        s.flush()
        out = PC.owner_slip_dict(x, None, None)
    audit(p.email, "owner_slip_logged", {"slip_id": out["id"], "legs": len(body.legs), "kind": body.kind}, client_ip(request))
    return out


@api.get("/owner-slips")
def owner_slip_list(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), p: Principal = Depends(current_user)):
    with session_scope() as s:
        from sqlalchemy import func
        total = s.scalar(select(func.count()).select_from(OwnerSlip).where(OwnerSlip.created_by == p.email)) or 0
        rows = list(s.scalars(select(OwnerSlip).where(OwnerSlip.created_by == p.email).order_by(OwnerSlip.id.desc())
                              .offset(offset).limit(limit)))
        ids = [x.id for x in rows]
        st, tk = PC._latest(s, ids, "settlement"), PC._latest(s, ids, "takeaway")
        return {"items": [PC.owner_slip_dict(x, st.get(x.id), tk.get(x.id)) for x in rows], "total": total,
                "notes": ["Your own record of slips placed elsewhere, not GIZER picks. Never part of model performance statistics.",
                          "Settled from final box scores with the paper ledger's rules (postponed game or player who did not "
                          "play: void; exact line: push)."]}


@api.get("/owner-slips/summary")
def owner_slip_summary(p: Principal = Depends(current_user)):
    with session_scope() as s:
        return PC.owner_slip_summary(s, p.email)


@api.post("/owner-slips/{slip_id}/takeaway")
def owner_slip_takeaway(slip_id: int, body: TakeawayBody, request: Request, p: Principal = Depends(require_owner)):
    """Append a written post-slip review. Earlier takeaways are kept; the latest is shown."""
    with session_scope() as s:
        x = s.get(OwnerSlip, slip_id)
        if x is None or x.created_by != p.email:
            raise ApiError(404, "not_found", "Slip not found.")
        r = OwnerSlipResult(slip_id=slip_id, kind="takeaway", result=None, legs=[], takeaway=body.text.strip(), created_by=p.email)
        s.add(r)
        s.flush()
        out = {"slip_id": slip_id, "takeaway_id": r.id, "takeaway": r.takeaway, "takeaway_at": r.settled_at}
    audit(p.email, "owner_slip_takeaway", {"slip_id": slip_id}, client_ip(request))
    return out
