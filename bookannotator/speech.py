"""Speech and thought presentation as passages.

The speech layer stores passages, i.e. token spans within (or across)
sentences, each with a category from Semino & Short (2004) and a speaker:

    layers/speech.json  {"spans": [[start, end_excl, "DS:c3", {"why": "..."}?], ...],
                         "prefilled": true}

Text outside any passage is narration. Review progress is the usual
per-sentence reviewed set (layers/speech.review.json).

Reference: Semino, E. & Short, M. (2004). Corpus Stylistics: Speech, Writing
and Thought Presentation in a Corpus of English Writing. Routledge.
"""
from __future__ import annotations

import copy
import re

from .store import NARRATOR, Book

UNKNOWN = "?"

SPEECH_TYPES = [
    # speech presentation
    {"code": "DS", "name": "direct speech", "group": "speech", "key": "d"},
    {"code": "FDS", "name": "free direct speech", "group": "speech", "key": "e"},
    {"code": "IS", "name": "indirect speech", "group": "speech", "key": "i"},
    {"code": "FIS", "name": "free indirect speech", "group": "speech", "key": "f"},
    {"code": "NRSA", "name": "narrator's representation of speech act", "group": "speech", "key": "r"},
    {"code": "NV", "name": "narrator's representation of voice", "group": "speech", "key": "v"},
    # thought presentation (same keys with Shift)
    {"code": "DT", "name": "direct thought", "group": "thought", "key": "D"},
    {"code": "FDT", "name": "free direct thought", "group": "thought", "key": "E"},
    {"code": "IT", "name": "indirect thought", "group": "thought", "key": "I"},
    {"code": "FIT", "name": "free indirect thought", "group": "thought", "key": "F"},
    {"code": "NRTA", "name": "narrator's representation of thought act", "group": "thought", "key": "R"},
    {"code": "NI", "name": "internal narration", "group": "thought", "key": "V"},
]
TYPE_CODES = {t["code"] for t in SPEECH_TYPES}


def parse_label(label: str) -> tuple[str, str]:
    t, _, s = str(label).partition(":")
    return (t if t in TYPE_CODES else "DS"), (s or UNKNOWN)


def make_label(type_code: str, speaker: str) -> str:
    return f"{type_code}:{speaker or UNKNOWN}"


# ------------------------------------------------------------------ speaker matching

def _norm(s: str) -> str:
    return re.sub(r"[^\w\s]", "", s).strip().lower()


def match_character(cand: str, chars: list[dict]) -> str | None:
    """Character whose name or alias occurs in an attribution like 'said Joe'."""
    c = _norm(cand)
    if not c:
        return None
    words = c.split()
    for ch in chars:
        if ch["id"] == NARRATOR:
            continue
        for name in [ch["name"], *ch.get("aliases", [])]:
            n = _norm(name)
            if not n:
                continue
            if c == n or (" " in n and n in c):
                return ch["id"]
            if len(n.split()) == 1 and n in words:
                # short aliases like "I" only at the start of an attribution ("I faltered", "said I")
                if len(n) > 2 or n in words[:2]:
                    return ch["id"]
    return None


# ------------------------------------------------------------------ pre-filling

def quote_source(b: Book, layers: list[dict]) -> str:
    """Prefer CLiC's quotations (more precise) over the built-in ones."""
    ready = {l["id"] for l in layers if l.get("status", "ready") == "ready"}
    return "clic_quotes" if "clic_quotes" in ready else "quotes"


def _spans_in(b: Book, lid: str, a: int, z: int) -> list[list]:
    """Spans of a layer clipped to the token range [a, z)."""
    out = []
    for sp in b.content(lid).get("spans", []):
        if sp[1] > a and sp[0] < z:
            out.append([max(sp[0], a), min(sp[1], z), sp[2]])
    return out


def _text(b: Book, a: int, z: int) -> str:
    T = b.doc["tokens"]
    return b.text[T["start"][a]:T["end"][z - 1]].replace("\n", " ")


def propose(b: Book, sids: list[int], chars: list[dict], layers: list[dict]) -> list[list]:
    """Suggested passages for quotations that start in the given sentences.

    Every quotation (CLiC's if available) becomes one direct-speech passage,
    also when it runs over several sentences. The speaker comes from
    attributions in the sentences it touches (spaCy subjects of speech verbs,
    CLiC suspensions, other narration), or continues the previous speaker when
    a paragraph holds nothing but quoted speech."""
    import bisect

    S, T = b.doc["sentences"], b.doc["tokens"]
    starts = S["start_tok"]
    wanted = set(sids)
    qsrc = quote_source(b, layers)
    has_susp = any(l["id"] == "clic_suspensions" and l.get("status", "ready") == "ready" for l in layers)
    quotes = sorted(b.content(qsrc).get("spans", []))
    qidx = b.span_index(qsrc)

    def sent_of(tok: int) -> int:
        return bisect.bisect_right(starts, tok) - 1

    out, prev_speaker, prev_para = [], None, None
    for q0, q1, *_ in quotes:
        s0, s1 = sent_of(q0), sent_of(q1 - 1)
        if s0 not in wanted:
            continue
        para = S["para"][s0]
        if para != prev_para:
            prev_speaker, prev_para = None, para
        a, z = starts[s0], S["end_tok"][s1]
        cands = [c for sid in range(s0, s1 + 1) for c in S["attrib"][sid]]
        if has_susp:
            cands += [_text(b, x0, x1) for x0, x1, _ in _spans_in(b, "clic_suspensions", a, z)]
        outside = [i for i in range(a, z) if qidx[i] is None
                   and re.search(r"\w", b.text[T["start"][i]:T["end"][i]])]
        if outside:
            cands.append(_text(b, outside[0], outside[-1] + 1))
        who, why = None, ""
        for c in cands:
            who = match_character(c, chars)
            if who:
                why = f"attributed: “{c[:40]}”"
                break
        if who is None and prev_speaker and not outside:
            who, why = prev_speaker, "continues the previous speaker"
        if who is None:
            why = "speaker unknown" + (f" (candidate: “{cands[0][:40]}”)" if cands else "")
        out.append([q0, q1, make_label("DS", who or UNKNOWN), {"why": why, "auto": True}])
        if who:
            prev_speaker = who
    return out


def prefill(b: Book, sids: list[int], chars: list[dict], layers: list[dict]) -> int:
    """Replace the passages starting in the given (unreviewed) sentences by
    suggestions. Returns the number of passages proposed. The caller pushes
    the undo snapshot."""
    S = b.doc["sentences"]
    rev = b.reviewed("speech")
    sids = [s for s in sids if S["start_tok"][s] not in rev]
    if not sids:
        return 0
    covered = set()
    for s in sids:
        covered.update(range(S["start_tok"][s], S["end_tok"][s]))
    c = copy.deepcopy(b.content("speech"))
    keep = [sp for sp in c.get("spans", []) if sp[0] not in covered]
    new = propose(b, sids, chars, layers)
    # never overlap passages that are kept (e.g. in confirmed sentences)
    taken = set()
    for sp in keep:
        taken.update(range(sp[0], sp[1]))
    new = [sp for sp in new if not any(i in taken for i in range(sp[0], sp[1]))]
    c["spans"] = sorted(keep + new, key=lambda sp: (sp[0], sp[1]))
    c["prefilled"] = True
    b.save_content("speech", c)
    return len(new)


# ------------------------------------------------------------------ migration

def migrate_sentence_speakers(b: Book, old: dict, layers: list[dict]) -> tuple[dict, set[int]]:
    """Convert the old per-sentence speaker sets into passages.

    - narrator only            -> no passage (narration), sentence reviewed
    - character(s) + quotes    -> DS passage over each quotation (first character)
    - character(s), no quotes  -> FDS passage over the whole sentence
                                  (dialogue without quotation marks, e.g. McCarthy)
    All formerly annotated sentences count as reviewed."""
    S = b.doc["sentences"]
    start_to_sid = {st: i for i, st in enumerate(S["start_tok"])}
    qsrc = quote_source(b, layers)
    spans, reviewed = [], set()
    for key, speakers in old.get("sentences", {}).items():
        sid = start_to_sid.get(int(key))
        if sid is None:
            continue
        reviewed.add(int(key))
        chars = [s for s in speakers if s != NARRATOR]
        if not chars:
            continue
        a, z = S["start_tok"][sid], S["end_tok"][sid]
        quotes = _spans_in(b, qsrc, a, z)
        if quotes:
            for q0, q1, _ in quotes:
                spans.append([q0, q1, make_label("DS", chars[0])])
        else:
            spans.append([a, z, make_label("FDS", chars[0])])
    return {"spans": sorted(spans), "prefilled": False, "migrated_from": "sentence-speakers"}, reviewed


# ------------------------------------------------------------------ derived views

def sentence_speakers(b: Book, sid: int) -> tuple[list[str], list[list]]:
    """Speakers of a sentence (passage speakers + narrator for narration) and
    the passages overlapping it."""
    S, T = b.doc["sentences"], b.doc["tokens"]
    a, z = S["start_tok"][sid], S["end_tok"][sid]
    idx = b.span_index("speech")
    spans = b.content("speech").get("spans", [])
    ks, inside = [], set()
    for i in range(a, z):
        k = idx[i]
        if k is not None:
            inside.add(i)
            if k not in ks:
                ks.append(k)
    passages = [spans[k] for k in ks]
    speakers = []
    narration = any(i not in inside and re.search(r"\w", b.text[T["start"][i]:T["end"][i]]) for i in range(a, z))
    if narration:
        speakers.append(NARRATOR)
    for sp in passages:
        who = parse_label(sp[2])[1]
        if who not in speakers:
            speakers.append(who)
    return speakers, passages


def ensure(b: Book, layers: list[dict], chars: list[dict]) -> None:
    """Bring the speech layer up to date before use:
    1. convert v1 per-sentence speakers into passages (backup in speech.v1.json),
    2. pre-fill suggestions once for a suggestion-level layer."""
    import json

    c = b.content("speech")
    if "sentences" in c and "spans" not in c:
        backup = b.dir / "layers" / "speech.v1.json"
        if not backup.exists():
            backup.write_text(json.dumps(c, ensure_ascii=False), encoding="utf-8")
        new, reviewed = migrate_sentence_speakers(b, c, layers)
        b.save_content("speech", new)
        b.save_reviewed("speech", b.reviewed("speech") | reviewed)
        c = new
    level = next((l.get("level") for l in layers if l["id"] == "speech"), "suggestion")
    if level == "suggestion" and not c.get("prefilled"):
        prefill(b, list(range(b.doc["n_sentences"])), chars, layers)
