"""Score-guided voice map.

When the person has loaded a score with two vocal parts, the score already
says who sings when and at what pitch. This replaces the guesswork in
`voicemap.label_segments`:

- a line only one part sings is a solo for that voice, taken from the vocal
  stem;
- a line both parts sing is a duet: within each model chunk, the separated
  stream whose pitch sits nearer a part's notes is that part (the model's
  output order is only stable inside one chunk);
- both parts on the same note is a unison line;
- sung audio the score has no note for goes to the part whose nearest note
  is closer, so a slightly misaligned score never drops a line and never
  copies one singer into the other's voice; only an even tie is kept in both.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from dataclasses import dataclass

from .voicemap import MIN_RMS, WINDOW_SECONDS, Segment, Window

STEP_SECONDS = 0.05
# Notes in one phrase have small rests between them; bridge them so a phrase
# is one solo, not a string of fragments.
BRIDGE_SECONDS = 0.35
MAX_NOTES = 20_000
MAX_INTERVAL = 12.0  # semitones; a wrong octave costs no more than this


@dataclass
class Note:
    voice: int
    start: float
    end: float
    midi: float


def parse_guide(raw: str | list | None) -> list[Note]:
    """Validate the guide: a list of {voice: 1|2, start, end, midi} in song seconds."""
    if raw is None or raw == "":
        return []
    items = json.loads(raw) if isinstance(raw, str) else raw
    if not isinstance(items, list):
        raise ValueError("the score guide must be a list of notes")
    if len(items) > MAX_NOTES:
        raise ValueError("the score guide has too many notes")
    notes: list[Note] = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("each score note must be an object")
        voice = item.get("voice")
        values = [item.get(key) for key in ("start", "end", "midi")]
        if voice not in (1, 2) or isinstance(voice, bool):
            raise ValueError("each score note needs voice 1 or 2")
        if not all(
            isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
            for v in values
        ):
            raise ValueError("each score note needs numeric start, end and midi")
        start, end, midi = (float(v) for v in values)
        if start < 0 or end <= start or not 0 <= midi <= 127:
            raise ValueError("a score note has an invalid time or pitch")
        notes.append(Note(voice=voice, start=start, end=end, midi=midi))
    voices = {note.voice for note in notes}
    if notes and voices != {1, 2}:
        raise ValueError("the score guide needs notes for both voices")
    return notes


def _hz_to_midi(hz: float) -> float:
    return 69.0 + 12.0 * math.log2(hz / 440.0)


def _active(notes: Sequence[Note], voice: int, start: float, end: float) -> list[Note]:
    return [n for n in notes if n.voice == voice and n.start < end and n.end > start]


def _expected(notes: Sequence[Note], voice: int, start: float, end: float) -> float | None:
    """Time-weighted mean pitch of a part over [start, end)."""
    total = 0.0
    weight = 0.0
    for note in _active(notes, voice, start, end):
        overlap = min(end, note.end) - max(start, note.start)
        total += note.midi * overlap
        weight += overlap
    return total / weight if weight > 0 else None


def _bridged(notes: Sequence[Note], voice: int) -> list[tuple[float, float]]:
    spans: list[tuple[float, float]] = []
    for note in sorted((n for n in notes if n.voice == voice), key=lambda n: n.start):
        if spans and note.start - spans[-1][1] <= BRIDGE_SECONDS:
            spans[-1] = (spans[-1][0], max(spans[-1][1], note.end))
        else:
            spans.append((note.start, note.end))
    return spans


def _covers(spans: Sequence[tuple[float, float]], time: float) -> bool:
    return any(a <= time < b for a, b in spans)


def _sung(windows: Sequence[Window], time: float) -> bool:
    index = int(time // WINDOW_SECONDS)
    if 0 <= index < len(windows):
        return max(windows[index].rms) >= MIN_RMS
    return False


def _frame_kind(notes, spans, windows, time: float) -> tuple[str, int | None]:
    one = _covers(spans[1], time)
    two = _covers(spans[2], time)
    if one and two:
        a = _expected(notes, 1, time, time + STEP_SECONDS)
        b = _expected(notes, 2, time, time + STEP_SECONDS)
        if a is not None and b is not None and abs(a - b) < 0.5:
            return "unison", None
        return "both", None
    if one or two:
        return "solo", 1 if one else 2
    if not _sung(windows, time):
        return "none", None
    gap1, gap2 = _gap(spans[1], time), _gap(spans[2], time)
    if abs(gap1 - gap2) < STEP_SECONDS:
        return "unscored", None
    return "unscored", 1 if gap1 < gap2 else 2


def _gap(spans: Sequence[tuple[float, float]], time: float) -> float:
    """Seconds from `time` to the nearest span of one part."""
    return min((max(a - time, time - b, 0.0) for a, b in spans), default=math.inf)


def _chunk_order(
    notes: Sequence[Note],
    windows: Sequence[Window],
    segments: Sequence[Segment],
    chunk: tuple[float, float],
) -> tuple[int | None, float]:
    """Which stream is Voice 1 inside one chunk, and how sure that is (0..1)."""
    direct = 0.0
    swapped = 0.0
    for window in windows:
        start, end = window.time, window.time + WINDOW_SECONDS
        if start < chunk[0] or end > chunk[1]:
            continue
        if not any(s.kind == "both" and s.start < end and s.end > start for s in segments):
            continue
        e1 = _expected(notes, 1, start, end)
        e2 = _expected(notes, 2, start, end)
        if e1 is None or e2 is None or None in window.f0:
            continue
        m0 = _hz_to_midi(window.f0[0])  # type: ignore[arg-type]
        m1 = _hz_to_midi(window.f0[1])  # type: ignore[arg-type]
        direct += min(MAX_INTERVAL, abs(m0 - e1)) + min(MAX_INTERVAL, abs(m1 - e2))
        swapped += min(MAX_INTERVAL, abs(m0 - e2)) + min(MAX_INTERVAL, abs(m1 - e1))
    total = direct + swapped
    if total == 0:
        return None, 0.0
    return (0 if direct <= swapped else 1), abs(direct - swapped) / total


def guided_segments(
    notes: Sequence[Note],
    windows: Sequence[Window],
    duration: float,
    chunks: Sequence[tuple[float, float]],
) -> list[Segment]:
    """Build a fully labelled map from the score.

    `chunks` are the model chunks as (start, end) seconds; a duet region is
    split at each chunk's midpoint of overlap so every piece has one order.
    """
    spans = {1: _bridged(notes, 1), 2: _bridged(notes, 2)}
    segments: list[Segment] = []
    steps = int(math.ceil(duration / STEP_SECONDS))
    for step in range(steps):
        time = step * STEP_SECONDS
        kind, voice = _frame_kind(notes, spans, windows, time)
        if segments and segments[-1].reason == kind and segments[-1].voice == voice:
            segments[-1].end = min(duration, time + STEP_SECONDS)
            continue
        segments.append(
            Segment(
                kind=("solo" if voice else "unison") if kind == "unscored" else kind,
                start=time,
                end=min(duration, time + STEP_SECONDS),
                voice=voice,
                reason=kind,
            )
        )

    # Each chunk owns the time up to the middle of its overlap with the next.
    bounds: list[tuple[float, float]] = []
    for index, chunk in enumerate(chunks):
        own_start = bounds[-1][1] if bounds else 0.0
        own_end = (chunk[1] + chunks[index + 1][0]) / 2 if index + 1 < len(chunks) else duration
        bounds.append((own_start, own_end))
    orders = [_chunk_order(notes, windows, segments, chunk) for chunk in chunks]

    labelled: list[Segment] = []
    for segment in segments:
        segment.confidence = 1.0
        segment.reason = "score" if segment.reason != "unscored" else "unscored"
        if segment.kind != "both":
            labelled.append(segment)
            continue
        for (own_start, own_end), (slot, sure) in zip(bounds, orders, strict=True):
            a = max(segment.start, own_start)
            b = min(segment.end, own_end)
            if b <= a:
                continue
            labelled.append(
                Segment(
                    kind="both",
                    start=a,
                    end=b,
                    voice1_slot=slot if slot is not None else 0,
                    confidence=round(sure, 3) if slot is not None else 0.0,
                    reason="score",
                )
            )
    return labelled
