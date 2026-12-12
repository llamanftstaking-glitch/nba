"""Operator CLI: `gizer <command>`. Every command is reproducible and safe to re-run."""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date


def _print(x):
    print(json.dumps(x, indent=2, default=str))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="gizer")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("init-db", help="create schema + immutability triggers (dev/test; production uses alembic)")
    sub.add_parser("seed", help="seed reference teams/seasons")
    p = sub.add_parser("ingest-results"); p.add_argument("--season"); p.add_argument("--max-boxes", type=int)
    p = sub.add_parser("ingest-slate"); p.add_argument("--date")
    sub.add_parser("ingest-injuries")
    sub.add_parser("quickstart", help="fast first pass: today's slate, injuries, projected lineups, Kalshi markets and an edition")
    p = sub.add_parser("ingest-starters", help="confirmed starters + DNPs from box scores"); p.add_argument("--since", required=True); p.add_argument("--max-games", type=int)
    p = sub.add_parser("backtest", help="walk-forward evaluation of all model families"); p.add_argument("--no-register", action="store_true")
    p = sub.add_parser("edition", help="publish a research edition"); p.add_argument("--date"); p.add_argument("--kind", default="morning")
    p = sub.add_parser("settle"); p.add_argument("--date")
    p = sub.add_parser("run-job", help="run one named job inline"); p.add_argument("name"); p.add_argument("--args", default="{}")
    sub.add_parser("worker", help="run the durable job worker")
    sub.add_parser("scheduler", help="run the scheduler")
    sub.add_parser("bootstrap-owner", help="create/update the owner account from GIZER_OWNER_EMAIL/PASSWORD")
    sub.add_parser("status")
    sub.add_parser("cortex-load", help="load the CORTEX knowledge files into the database")
    ce = sub.add_parser("cortex-eval", help="free retrieval check against the benchmark"); ce.add_argument("--split", default="all")
    cb = sub.add_parser("cortex-benchmark", help="paid answer benchmark (development allocation)")
    cb.add_argument("--limit", type=int, default=20); cb.add_argument("--split", default="dev"); cb.add_argument("--mode", default="light", choices=["light", "standard"])
    lv = sub.add_parser("live", help="run the live game ingestion loop")
    lv.add_argument("--once", action="store_true")
    jv = sub.add_parser("jarvis-verify")
    jv.add_argument("--ping", action="store_true")
    sub.add_parser("model-cards", help="render MODEL-CARDS.md content from the registry")
    er = sub.add_parser("edge-report", help="store the edge report for a date (D-055); --backfill-from stores a range; --show prints the combined report")
    er.add_argument("--date"); er.add_argument("--backfill-from"); er.add_argument("--show", action="store_true"); er.add_argument("--days", type=int, default=30)
    sc = sub.add_parser("screen", help="DvP + usage screen for a date (D-054); --check-from replays it on past slates")
    sc.add_argument("--date"); sc.add_argument("--check-from"); sc.add_argument("--check-to")
    a = ap.parse_args(argv)

    from . import ingestion
    from .config import get_settings
    from .db import create_all_for_tests

    d = lambda v: date.fromisoformat(v) if v else ingestion.today_et()  # noqa: E731
    if a.cmd == "init-db":
        create_all_for_tests(); print("schema ready")
    elif a.cmd == "seed":
        ingestion.seed_reference(); print("seeded")
        try:        # the knowledge library ships as files; loading is idempotent and never blocks startup
            from . import cortex
            r = cortex.load_library()
            print(f"cortex library: {r['concepts']} records ({r['added']} new, {r['changed']} changed, {r['problem_count']} rejected)")
        except Exception as e:
            print(f"cortex library not loaded: {type(e).__name__}")
    elif a.cmd == "cortex-load":
        from . import cortex
        _print(cortex.load_library())
    elif a.cmd == "cortex-eval":
        from . import cortex
        _print(cortex.retrieval_eval(a.split))
    elif a.cmd == "cortex-benchmark":
        from . import cortex
        _print(cortex.run_answers(a.limit, a.split, a.mode))
    elif a.cmd == "ingest-results":
        for season in ([a.season] if a.season else get_settings().season_list):
            _print(ingestion.ingest_results(season, a.max_boxes))
    elif a.cmd == "ingest-slate":
        _print(ingestion.ingest_slate(d(a.date)))
    elif a.cmd == "ingest-starters":
        _print(ingestion.ingest_confirmed_starters(date.fromisoformat(a.since), max_games=a.max_games))
    elif a.cmd == "quickstart":
        from .jobs import run_inline
        from .lineups import refresh_lineups
        r = ingestion.quickstart()
        lu = refresh_lineups(ingestion.today_et())
        r["lineups"] = {k: lu.get(k) for k in ("confirmed", "projected", "unknown", "fallback_teams", "provider_errors")}
        try:
            ed = run_inline("edition", {"kind": "update"})
            r["edition"] = {k: ed.get(k) for k in ("edition", "selections", "qualified", "combos")}
        except Exception as e:
            r["edition"] = {"error": str(e)[:200]}
        _print(r)
    elif a.cmd == "ingest-injuries":
        _print(ingestion.ingest_injuries())
    elif a.cmd == "backtest":
        from .modeling import run_all_backtests
        _print(run_all_backtests(register=not a.no_register))
    elif a.cmd == "edition":
        from .research import publish_edition
        _print(publish_edition(d(a.date), a.kind))
    elif a.cmd == "settle":
        from .ledger import settle_date
        _print(settle_date(d(a.date)))
    elif a.cmd == "run-job":
        from .jobs import run_inline
        _print(run_inline(a.name, json.loads(a.args)))
    elif a.cmd == "worker":
        from .jobs import worker_loop
        worker_loop()
    elif a.cmd == "scheduler":
        from .jobs import scheduler_loop
        scheduler_loop()
    elif a.cmd == "bootstrap-owner":
        from .security import bootstrap_owner
        print(bootstrap_owner())
    elif a.cmd == "edge-report":
        from . import edge_report
        from .db import session_scope
        if a.show:
            with session_scope() as s:
                _print(edge_report.report(s, days=a.days))
        elif a.backfill_from:
            _print(edge_report.backfill(date.fromisoformat(a.backfill_from), d(a.date)))
        else:
            _print(edge_report.store(d(a.date)))
    elif a.cmd == "screen":
        from . import dvp
        from .db import session_scope
        with session_scope() as s:
            if a.check_from:
                _print(dvp.history_check(s, date.fromisoformat(a.check_from), d(a.check_to)))
            else:
                _print(dvp.screen(s, d(a.date)))
    elif a.cmd == "model-cards":
        from .modelcards import render
        print(render())
    elif a.cmd == "status":
        from .jobs import operations_status
        _print(operations_status())
    elif a.cmd == "live":
        from .live import run_loop
        run_loop(once=a.once)
    elif a.cmd == "jarvis-verify":
        # Free check of the key and the configured model ids. --ping also sends one tiny paid request (well under
        # one cent, taken from the development allocation) to prove a real answer comes back and is accounted for.
        from . import ai_budget, jarvis
        if not jarvis.configured():
            print("ANTHROPIC_API_KEY is not set in this environment. Nothing was called.")
            return 1
        out = {"models": jarvis.verify_models(force=True)}
        if a.ping and out["models"]["ok"]:
            model = out["models"]["models"]["light"]
            uid = ai_budget.reserve("dev", model, "verify", 200, 64)
            try:
                with jarvis.client().messages.stream(model=model, max_tokens=64, output_config={"effort": "low"},
                                                     messages=[{"role": "user", "content": "Reply with the single word: ready"}]) as st:
                    msg = st.get_final_message()
                cost = ai_budget.settle(uid, msg.usage, getattr(msg, "_request_id", None))
                out["ping"] = {"reply": "".join(b.text for b in msg.content if b.type == "text")[:40], "stop_reason": msg.stop_reason,
                               "cost_usd": cost, "input_tokens": msg.usage.input_tokens, "output_tokens": msg.usage.output_tokens}
            except Exception as e:
                ai_budget.assume(uid, type(e).__name__)
                out["ping"] = {"error": type(e).__name__}
        out["budget"] = {k: v for k, v in ai_budget.status().items() if k in ("spent_usd", "remaining_usd", "usable_usd", "state")}
        _print(out)
        return 0 if out["models"]["ok"] and "error" not in out.get("ping", {}) else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
