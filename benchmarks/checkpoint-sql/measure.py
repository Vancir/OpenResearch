import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import time
from contextlib import closing

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "shipped-prompts/skills/orx-compute/assets"))
import orx_run

migration = (ROOT / "crates/store/migrations/0001_store/up.sql").read_text()
SCHEMA = migration[migration.index("CREATE TABLE chat_sessions ("):migration.index("CREATE TABLE chat_turns (")]
CANDIDATE = SCHEMA.replace("WHERE instr(parts_json, 'prompt') > 0",
    "WHERE (role='assistant' AND completed_at IS NULL) OR instr(parts_json, 'prompt') > 0")
SEARCH = (ROOT / "crates/store/migrations/0002_chat_search/up.sql").read_text()
LOOKUP = "SELECT id FROM chat_messages WHERE session_id=? AND instr(parts_json,'prompt')>0"
FIELDS = ("completed_at", "result_native_session_id", "result_native_message_id", "native_harness")
INSERT = """INSERT INTO chat_messages(id, session_id, role, created_at, parent_id,
    parts_json, completed_at, result_native_session_id, result_native_message_id, native_harness)
    VALUES('m','s','assistant',1,'parent',:parts_json,:completed_at,:result_native_session_id,:result_native_message_id,:native_harness)"""
RETURNING = " RETURNING session_id,role,created_at,completed_at,parent_id,length(parts_json)"


UPSERT = INSERT + " ON CONFLICT(id) DO UPDATE SET parts_json=excluded.parts_json, " + ", ".join(
    f"{name}=coalesce(excluded.{name},{name})" for name in FIELDS
) + " WHERE parts_json<>excluded.parts_json OR " + " OR ".join(
    f"{name} IS NOT coalesce(excluded.{name},{name})" for name in FIELDS
) + RETURNING
ARMS = (("base", SCHEMA, False), ("live", CANDIDATE, False),
        ("baseSearch", SCHEMA, True), ("liveSearch", CANDIDATE, True))
ORDERS = ((0, 1, 3, 2), (1, 2, 0, 3), (2, 3, 1, 0), (3, 0, 2, 1))
SHAPES = (("coarse", 16), ("fine", 256), ("earlyPrompt", 256), ("chinese", 256))


def fixture(shape, count, size=262144):
    seed = "实验。 abc" if shape == "chinese" else "The quick brown fox. "
    text = (seed * (size // len(seed.encode()) + 1)).encode()[:size].decode(errors="ignore")
    text += " " * (size - len(text.encode()))
    prelude = [{"type": "prompt", "prompt": {"resolved": True}}] if shape == "earlyPrompt" else []
    blobs = []
    with closing(sqlite3.connect(":memory:")) as db:
        for i in range(1, count + 1):
            parts = prelude + [{"type": "text", "text": text[:i * len(text) // count]}]
            blob, = db.execute("SELECT jsonb(?)", (json.dumps(parts, ensure_ascii=False),)).fetchone()
            blobs.append(blob)
    return blobs, parts


def write(db, params):
    with db:
        db.execute("BEGIN IMMEDIATE")
        exists, = db.execute("SELECT EXISTS(SELECT 1 FROM chat_messages WHERE id='m')").fetchone()
        row = db.execute(UPSERT, params).fetchone()
        if not exists:
            db.execute("UPDATE chat_sessions SET active_leaf_id='m' WHERE id='s'")
        return row


def setup(db, schema, search):
    db.executescript("PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;" + schema + (SEARCH if search else ""))
    db.execute("INSERT INTO chat_sessions(id,project_id,harness,created_at,updated_at) VALUES('s','p','acp',0,0)")
    db.commit()


def check_lookup(db, matches):
    for suffix, expected in (("", matches), (" AND role='assistant'", matches - {"user"}),
                             (" AND instr(parts_json,'Gtypegprompt')>0", matches & {"card", "m"})):
        sql = LOOKUP + suffix
        plan = db.execute("EXPLAIN QUERY PLAN " + sql, ("s",)).fetchall()
        if not any("idx_chat_messages_prompts" in row[-1] for row in plan):
            raise ValueError(plan)
        ids = {row[0] for row in db.execute(sql, ("s",))}
        if ids != expected:
            raise ValueError((suffix, ids, expected))


def check_transitions(schema, search):
    with closing(sqlite3.connect(":memory:")) as db:
        setup(db, schema, search)
        card = [{"type": "prompt", "prompt": {"resolved": False}}]
        text = [{"type": "text", "text": "edited content"}]
        mention = [{"type": "text", "text": "mentions prompt only"}]
        insert = """INSERT INTO chat_messages(id,session_id,role,created_at,parts_json,completed_at)
                    VALUES(?,'s',?,0,jsonb(?),?)"""
        db.executemany(insert, [(str(i), "assistant", json.dumps(text), 1) for i in range(128)])
        db.executemany(insert, [("user", "user", json.dumps(mention), None),
                               ("card", "assistant", json.dumps(card), 1),
                               ("m", "assistant", json.dumps(text), None)])
        for parts, done in ((text, None), (card, None), (text, None), (text, 3), (card, 3)):
            db.execute("UPDATE chat_messages SET parts_json=jsonb(?),completed_at=? WHERE id='m'",
                       (json.dumps(parts), done))
            check_lookup(db, {"card", "user"} | ({"m"} if parts == card else set()))
            if search:
                found = db.execute("""SELECT id FROM chat_messages WHERE id='m'
                    AND rowid IN (SELECT rowid FROM chat_search WHERE chat_search MATCH 'edited')""").fetchall()
                if found != ([("m",)] if done and parts == text else []):
                    raise ValueError("full-text search mismatch during edit")
        db.execute("DELETE FROM chat_messages WHERE id='m'")
        check_lookup(db, {"card", "user"})


def measure(blobs, parts, schema, search):
    with closing(sqlite3.connect(":memory:")) as db:
        setup(db, schema, search)
        defaults = dict.fromkeys(FIELDS)
        requests = [dict(defaults, parts_json=b, native_harness="acp") for b in blobs]
        requests[0]["result_native_session_id"] = "native"
        requests.append(dict(requests[-1], completed_at=42, result_native_message_id="final"))
        start = time.perf_counter_ns()
        cpu = time.process_time_ns()
        rows = [write(db, params) for params in requests[:-1]]
        stream_ms = (time.process_time_ns() - cpu) / 1e6
        elapsed = (time.perf_counter_ns() - start) / 1e6
        start = time.process_time_ns()
        for _ in range(12):
            found = db.execute(LOOKUP, ("s",)).fetchall()
        lookup_us = (time.process_time_ns() - start) / 12000
        if found != ([("m",)] if len(parts) > 1 else []):
            raise ValueError("live prompt results differ")
        start = time.perf_counter_ns()
        cpu = time.process_time_ns()
        rows.append(write(db, requests[-1]))
        finish_ms = (time.process_time_ns() - cpu) / 1e6
        elapsed += (time.perf_counter_ns() - start) / 1e6
        expected = [("s", "assistant", 1, p["completed_at"], "parent", len(p["parts_json"])) for p in requests]
        if rows != expected or write(db, requests[-1]) is not None:
            raise ValueError("checkpoint row or repeated completion mismatch")
        if write(db, dict(defaults, parts_json=blobs[-1])) is not None:
            raise ValueError("missing metadata overwrote stored fields")
        result, = db.execute("""SELECT json(parts_json) FROM chat_messages JOIN chat_sessions
            ON active_leaf_id=chat_messages.id AND session_id=chat_sessions.id
            WHERE completed_at=42 AND result_native_session_id='native'
            AND result_native_message_id='final' AND native_harness='acp'""").fetchall()
        if json.loads(result[0]) != parts or db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("stored message or index mismatch")
        if db.execute(LOOKUP, ("s",)).fetchall() != found:
            raise ValueError("completed prompt results differ")
        if search and db.execute("SELECT rowid FROM chat_search WHERE chat_search MATCH 'abc OR quick'").fetchall() != [(1,)]:
            raise ValueError("completed text missing from full-text search")
        return dict(cpuMs=stream_ms + finish_ms, wallMs=elapsed, writes=len(rows),
                    streamMs=stream_ms, finishMs=finish_ms, lookupUs=lookup_us,
                    logicalBytes=sum(r[-1] for r in rows), finalBytes=len(blobs[-1]))


def main():
    total = len(ORDERS) * len(ARMS) * len(SHAPES)
    run = orx_run.progress(total=total, phase="measure", unit="samples", interval=0)
    print("SQLite", sqlite3.sqlite_version, "Python", sys.version, "schema", hashlib.sha256(SCHEMA.encode()).hexdigest())
    if CANDIDATE == SCHEMA:
        raise ValueError("prompt index predicate not found")
    for arm, schema, search in ARMS:
        check_transitions(schema, search)
        print("TRANSITIONS OK", arm, hashlib.sha256((schema + (SEARCH if search else "")).encode()).hexdigest())
    step = 0
    for shape, count in SHAPES:
        blobs, parts = fixture(shape, count)
        print("INPUT", shape, count, hashlib.sha256(blobs[-1]).hexdigest())
        for block, order in enumerate(ORDERS):
            for position, index in enumerate(order):
                arm, schema, search = ARMS[index]
                metrics = measure(blobs, parts, schema, search)
                step += 1
                run.row("writesByCase", shape=shape, chunks=count, block=block, position=position, arm=arm, **metrics)
                run.step(step, verified=step)
        del blobs


if __name__ == "__main__":
    main()
