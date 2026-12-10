"""Governance documents and code must agree; the constitution must stay complete."""
import os
import re

import pytest

from gizer import jobs, research

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(__file__))))


def read(name):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        return f.read()


def test_constitution_has_all_25_rules():
    rules = re.findall(r"^\| (\d\d) \|", read("RESEARCH-CONSTITUTION.md"), flags=re.M)
    assert rules == [f"{i:02d}" for i in range(1, 26)]


def test_risk_policy_document_matches_code():
    doc = read("RISK-POLICY.md")
    p = research.RISK_POLICY
    assert p["version"] in doc
    assert f"{p['max_quote_age_hours']} hours" in doc and f"{p['max_injury_age_hours']} hours" in doc
    assert f"evidence ≥ {p['standard']['min_evidence']}" in doc and f"evidence ≥ {p['high_confidence']['min_evidence']}" in doc
    assert f"≥ {p['high_confidence']['min_forward_settled']} settled" in doc
    assert f"{int(p['max_plausible_edge'] * 100)} percentage points" in doc


def test_agents_document_lists_every_agent():
    doc = read("AGENTS.md")
    for a in jobs.AGENTS:
        assert f"| {a.number:02d} |" in doc


def test_governing_files_exist():
    for f in ["CLAUDE.md", "AGENTS.md", "PROJECT-STATE.md", "ARCHITECTURE.md", "ROADMAP.md", "CHANGELOG.md", "SECURITY.md",
              "DATA-SOURCES.md", "MODEL-CARDS.md", "RISK-POLICY.md", "DEPLOYMENT.md", "RUNBOOK.md",
              "RESEARCH-CONSTITUTION.md", "README.md", "docs/DECISIONS.md", "docs/research/REPOSITORY-AUDIT.md"]:
        assert os.path.exists(os.path.join(ROOT, f)), f


def test_product_source_has_no_certainty_marketing():
    banned = re.compile(r"guaranteed winner|free money|risk-free bet|can't lose|sure thing", re.I)
    for part in ("app", "components", "lib"):               # every source directory of the web app, not only the pages
        for base, _, files in os.walk(os.path.join(ROOT, "apps", "web", part)):
            for fn in files:
                if fn.endswith((".tsx", ".ts")):
                    with open(os.path.join(base, fn), encoding="utf-8") as f:
                        assert not banned.search(f.read()), fn


def test_one_forbidden_vocabulary_list_for_research_jarvis_and_knowledge():
    """Audit B18: three lists disagreed ("lock" alone passed in research and JARVIS text)."""
    from gizer import cortex, jarvis, research, vocabulary
    assert cortex.FORBIDDEN is vocabulary.FORBIDDEN_RE and jarvis.forbidden_in is vocabulary.forbidden_in
    for bad in ("This is a lock.", "LOCKED in", "a sure thing", "risk free", "Risk-Free", "can't lose", "Guaranteed"):
        assert vocabulary.forbidden_in(bad), bad
        with pytest.raises(ValueError, match="RULE 07"):
            research.assert_no_forbidden_language(bad)
    for fine in ("3 blocks and a steal", "shot clock violation", "unlocks the offense", "Lockett scored 12", "lock-down defender?"[:0], ""):
        assert vocabulary.forbidden_in(fine) is None, fine
    research.assert_no_forbidden_language("Model estimate 61%; paper research only.")


def test_top_picks_use_main_lines_and_rank_best_value_first(monkeypatch):
    """Owner decision D-041 (supersedes D-037's floor and ordering). The shipped floor is 55% on main lines only;
    ranking is margin over the price at the conservative end of the interval."""
    import inspect
    from types import SimpleNamespace as NS

    from gizer import research as R
    src = inspect.getsource(R)
    assert '"top_picks": {"min_prob": 0.55, "max_per_game": 5, "main_line_only": True,' in src
    assert '"min_usage_l10": 20.0, "min_usage_games": 5,' in src
    monkeypatch.setitem(R.RISK_POLICY["top_picks"], "min_prob", 0.55)

    def sel(prob, low, be, cls="standard", ev=90, main=True):
        return NS(prob=prob, prob_low=low, breakeven=be, classification=cls, evidence_score=ev,
                  evidence={"main_line": main})
    long_shot = sel(0.30, 0.27, 0.18)
    thin_fav = sel(0.86, 0.85, 0.84)             # -525 rung: very likely, almost no margin
    value = sel(0.60, 0.58, 0.50)                # near-even main line with a real margin
    small = sel(0.57, 0.55, 0.53)
    off_ladder = sel(0.90, 0.89, 0.80, main=False)  # a far ladder rung is never a top pick
    rejected = sel(0.70, 0.66, 0.55, cls="rejected")
    watch = sel(0.62, 0.48, 0.52, cls="watchlist")
    xs = (long_shot, thin_fav, value, small, off_ladder, rejected, watch)
    assert [R.top_pick_eligible(x) for x in xs] == [False, True, True, True, False, False, False]
    ranked = sorted([x for x in xs if R.top_pick_eligible(x)], key=R._rank_key)
    assert ranked == [value, small, thin_fav]                                                    # best value first
    assert R.RISK_POLICY["standard"]["min_edge_low"] == 0.0 and R.RISK_POLICY["max_plausible_edge"] == 0.10   # other gates untouched
    assert R.RISK_POLICY["qualifying_price_band"] == [0.15, 0.85]


def test_player_top_picks_need_a_high_usage_player(monkeypatch):
    """Owner decision D-043 (risk policy 1.4): a player selection is a top pick only when the player's usage rate
    averages at least 20% over his last 10 appearances, measured on at least 5 games. Game markets are unaffected;
    a missing usage rate never passes."""
    from types import SimpleNamespace as NS

    from gizer import research as R
    assert R.RISK_POLICY["version"] == "gizer-risk-1.5"           # 1.5 (D-044) adds thin legs; usage rule unchanged
    monkeypatch.setitem(R.RISK_POLICY["top_picks"], "min_prob", 0.55)
    monkeypatch.setitem(R.RISK_POLICY["top_picks"], "min_usage_l10", 20.0)

    def sel(usage, n=10, subject="player"):
        return NS(prob=0.62, prob_low=0.60, breakeven=0.52, classification="standard", evidence_score=80, subject_type=subject,
                  evidence={"main_line": True, "context": {"usage_l10": usage, "usage_n": n}})
    star, starter, role, unknown, thin = sel(31.0), sel(20.0), sel(14.5), sel(None, 0), sel(26.0, n=3)
    game = NS(prob=0.62, prob_low=0.60, breakeven=0.52, classification="standard", evidence_score=80, subject_type="team",
              evidence={"main_line": True})
    assert [R.top_pick_eligible(x) for x in (star, starter, role, unknown, thin, game)] == [True, True, False, False, False, True]
    assert R.RISK_POLICY["standard"]["min_edge_low"] == 0.0 and R.RISK_POLICY["top_picks"]["min_prob"] == 0.55  # nothing else moved


def test_main_line_is_the_ladder_rung_priced_closest_to_even():
    """A Kalshi ladder keeps one main line per player and stat, chosen from market prices only."""
    from types import SimpleNamespace as NS

    from gizer import research as R

    def q(line, side, be, market="player_fg3m", pid=7, book="Kalshi"):
        return NS(market=market, subject_type="player", subject_id=pid, book=book, line=line, side=side,
                  breakeven=be, evidence={})
    ladder = [q(0.5, "over", 0.90), q(0.5, "under", 0.14), q(1.5, "over", 0.62), q(1.5, "under", 0.42),
              q(2.5, "over", 0.41), q(2.5, "under", 0.63), q(3.5, "over", 0.18), q(3.5, "under", 0.85)]
    single = [q(24.5, "over", 0.52, market="player_pts", book="DK"), q(24.5, "under", 0.52, market="player_pts", book="DK")]
    game = [NS(market="total", subject_type="team", subject_id=None, book="Kalshi", line=221.5, side="over", breakeven=0.5, evidence={})]
    R.mark_main_lines(ladder + single + game)
    assert [x.line for x in ladder if x.evidence["main_line"]] == [2.5, 2.5]   # 0.41 is closest to 0.5
    assert all(x.evidence["main_line"] for x in single + game)


def test_risk_policy_1_5_thin_legs_and_slip_tiers():
    """Owner decision D-044 (risk policy 1.5): 1+ steals and 1+ threes overs are never top picks; slip-size floors are
    tiers on each selection (3-4 legs 80%, 78-79% only when backed; 6 legs 90%), not a top-pick floor."""
    import inspect

    from gizer import research as R
    src = inspect.getsource(R)
    assert R.RISK_POLICY["version"] == "gizer-risk-1.5"
    assert '"thin_legs": {"player_stl": 1.0, "player_fg3m": 1.0}}' in src
    assert '"slip_tiers": {"legs_3_4": 0.80, "legs_3_4_backed": 0.78, "legs_6": 0.90,' in src
    assert '"backed": {"min_low_margin": 0.05, "min_evidence": 80, "min_sample": 20}}' in src
    assert "and not is_thin_leg(sel))" in inspect.getsource(R.top_pick_eligible)
    assert R.RISK_POLICY["top_picks"]["min_prob"] in (0.5, 0.55)          # no hard 80% top-pick floor (conftest sets 0.5)
    doc = read("RISK-POLICY.md")
    assert "## 1.5" in doc and "D-044" in doc and "D-044" in read("docs/DECISIONS.md")

