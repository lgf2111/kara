"""Score-guided map tests on synthetic windows; no model and no audio."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from kara_duet.bridge import Bridge, Job
from kara_duet.guide import Note, guided_segments, parse_guide
from kara_duet.voicemap import Window

LOW_HZ = 164.8  # E3, midi 52
HIGH_HZ = 659.3  # E5, midi 76


def note(voice: int, start: float, end: float, midi: float) -> Note:
    return Note(voice=voice, start=start, end=end, midi=midi)


def windows(rows: list[tuple[float, float, float | None, float | None]]) -> list[Window]:
    return [
        Window(time=float(i), rms=(a, b), f0=(f0a, f0b)) for i, (a, b, f0a, f0b) in enumerate(rows)
    ]


def at(segments, time: float):
    return next(s for s in segments if s.start <= time < s.end)


def test_parse_guide_accepts_both_voices_and_rejects_bad_notes() -> None:
    raw = json.dumps(
        [
            {"voice": 1, "start": 0, "end": 1, "midi": 52},
            {"voice": 2, "start": 1, "end": 2, "midi": 76},
        ]
    )
    assert [n.voice for n in parse_guide(raw)] == [1, 2]
    assert parse_guide(None) == []
    for bad in (
        [{"voice": 3, "start": 0, "end": 1, "midi": 60}],
        [{"voice": True, "start": 0, "end": 1, "midi": 60}],
        [{"voice": 1, "start": 2, "end": 1, "midi": 60}],
        [{"voice": 1, "start": 0, "end": 1, "midi": float("nan")}],
        [{"voice": 1, "start": 0, "end": 1, "midi": 60}],  # only one voice
        {"voice": 1},
    ):
        with pytest.raises(ValueError):
            parse_guide(bad)


def test_score_decides_solos_and_bridges_short_rests() -> None:
    notes = [
        note(1, 0.0, 0.9, 52),
        note(1, 1.1, 2.0, 52),  # a 0.2 s rest inside one phrase
        note(2, 3.0, 5.0, 76),
    ]
    rows = (
        [(0.1, 0.0, LOW_HZ, None)] * 2 + [(0.0, 0.0, None, None)] + [(0.0, 0.1, None, HIGH_HZ)] * 2
    )
    segments = guided_segments(notes, windows(rows), 5.0, [(0.0, 5.0)])

    first = at(segments, 0.5)
    assert (first.kind, first.voice, first.start, first.end) == ("solo", 1, 0.0, 2.0)
    assert at(segments, 2.5).kind == "none"
    assert (at(segments, 4.0).kind, at(segments, 4.0).voice) == ("solo", 2)


def test_duet_order_is_chosen_per_chunk_by_pitch() -> None:
    notes = [note(1, 0.0, 8.0, 52), note(2, 0.0, 8.0, 76)]
    # Chunk one has the high voice on stream 0; chunk two flips the order.
    rows = [(0.1, 0.1, HIGH_HZ, LOW_HZ)] * 4 + [(0.1, 0.1, LOW_HZ, HIGH_HZ)] * 4
    segments = guided_segments(notes, windows(rows), 8.0, [(0.0, 4.5), (3.5, 8.0)])

    first, second = at(segments, 1.0), at(segments, 6.0)
    assert (first.kind, first.voice1_slot) == ("both", 1)
    assert (second.kind, second.voice1_slot) == ("both", 0)
    assert first.end == second.start == 4.0
    assert first.confidence > 0.5


def test_unison_and_unscored_singing_stay_in_both_voices() -> None:
    notes = [note(1, 0.0, 2.0, 64), note(2, 0.0, 2.0, 64)]
    rows = [(0.1, 0.1, 330.0, 330.0)] * 2 + [(0.1, 0.0, 300.0, None)] + [(0.0, 0.0, None, None)]
    segments = guided_segments(notes, windows(rows), 4.0, [(0.0, 4.0)])

    assert at(segments, 1.0).kind == "unison"
    unscored = at(segments, 2.5)
    assert (unscored.kind, unscored.reason) == ("unison", "unscored")
    assert at(segments, 3.5).kind == "none"


def test_bridge_guide_writes_the_score_and_reruns_from_saved_chunks(tmp_path: Path) -> None:
    bridge = Bridge(tmp_path, tmp_path / "unmixx", tmp_path / "jobs")
    job = Job("j", tmp_path / "job")
    job.directory.mkdir()
    started: list[list[str]] = []
    bridge._start_process = lambda _job, command, _phase: started.append(command) or True

    with pytest.raises(RuntimeError):
        bridge.guide(job, b"[]")
    (job.directory / "map.json").write_text("{}")
    for bad in (b"not json", b"[]", b"{}"):
        with pytest.raises(ValueError):
            bridge.guide(job, bad)

    body = json.dumps([{"voice": 1, "start": 0, "end": 1, "midi": 52}]).encode()
    bridge.guide(job, body)
    assert (job.directory / "guide.json").read_bytes() == body
    assert started[0][2:4] == ["--reuse", "--output-dir"]
    assert started[0][started[0].index("--guide") + 1] == str(job.directory / "guide.json")


def test_unscored_singing_goes_to_the_part_with_the_nearer_note() -> None:
    notes = [note(1, 0.0, 1.0, 52), note(2, 4.0, 5.0, 76)]
    # Singing runs on past each part's last note: it is that part, not both.
    rows = (
        [(0.1, 0.0, LOW_HZ, None)] * 2 + [(0.0, 0.0, None, None)] + [(0.0, 0.1, None, HIGH_HZ)] * 3
    )
    segments = guided_segments(notes, windows(rows), 6.0, [(0.0, 6.0)])

    late = at(segments, 1.5)
    assert (late.kind, late.voice, late.reason) == ("solo", 1, "unscored")
    early = at(segments, 3.5)
    assert (early.kind, early.voice, early.reason) == ("solo", 2, "unscored")
    assert at(segments, 5.5).voice == 2
    assert not any(s.kind == "unison" for s in segments)


def test_bridge_reuses_a_finished_split_of_the_same_stem(tmp_path: Path) -> None:
    bridge = Bridge(tmp_path, tmp_path / "unmixx", tmp_path / "jobs")
    started: list[list[str]] = []
    bridge._start_process = lambda _job, command, _phase: started.append(command) or True

    first = bridge.start(b"stem")
    assert len(started) == 1 and first.state == "running"
    (first.directory / "chunks").mkdir()
    (first.directory / "chunks" / "meta.json").write_text("{}")
    (first.directory / "map.json").write_text("{}")

    again = bridge.start(b"stem")
    assert (again.id, again.state, len(started)) == (first.id, "done", 1)
    assert bridge.start(b"another stem").id != first.id
    assert len(started) == 2
