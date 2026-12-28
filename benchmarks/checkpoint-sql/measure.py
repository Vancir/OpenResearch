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
INDEX = SCHEMA[SCHEMA.index("CREATE INDEX idx_chat_messages_prompts"):SCHEMA.index("CREATE INDEX idx_chat_messages_streaming")]
FIELDS = ("completed_at", "result_native_session_id", "result_native_message_id", "native_harness")
INSERT = """INSERT INTO chat_messages(id, session_id, role, created_at, parent_id,
    parts_json, completed_at, result_native_session_id, result_native_message_id, native_harness)
    VALUES('m','s','assistant',1,'parent',:parts_json,:completed_at,:result_native_session_id,:result_native_message_id,:native_harness)"""
RETURNING = " RETURNING session_id,role,created_at,completed_at,parent_id,length(parts_json)"


def statement(direct):
    header = "UPDATE chat_messages SET " if direct else INSERT + " ON CONFLICT(id) DO UPDATE SET "
    body = ":parts_json" if direct else "excluded.parts_json"
    values = ["parts_json=" + body]
    changed = ["parts_json<>" + body]
    for name in FIELDS:
        source = ":" + name if direct else "excluded." + name
        merged = f"coalesce({source},{name})"
        values.append(f"{name}={merged}")
        changed.append(f"{name} IS NOT {merged}")
    where = " WHERE id='m' AND (" if direct else " WHERE ("
    return header + ",".join(values) + where + " OR ".join(changed) + ")" + RETURNING


UPSERT, UPDATE = statement(False), statement(True)
ARMS = (("upsert", True, False), ("update", True, True), ("upsertControl", False, False), ("updateControl", False, True))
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


def write(db, direct, params):
    with db:
        db.execute("BEGIN IMMEDIATE")
        exists, = db.execute("SELECT EXISTS(SELECT 1 FROM chat_messages WHERE id='m')").fetchone()
        row = db.execute(UPDATE if direct and exists else UPSERT, params).fetchone()
        if not exists:
            db.execute("UPDATE chat_sessions SET active_leaf_id='m' WHERE id='s'")
        return row


def measure(blobs, parts, indexed, direct):
    with closing(sqlite3.connect(":memory:")) as db:
        db.executescript("PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;" +
                         (SCHEMA if indexed else SCHEMA.replace(INDEX, "")))
        db.execute("INSERT INTO chat_sessions(id,project_id,harness,created_at,updated_at) VALUES('s','p','acp',0,0)")
        db.commit()
        defaults = dict.fromkeys(FIELDS)
        requests = [dict(defaults, parts_json=b, native_harness="acp") for b in blobs]
        requests[0]["result_native_session_id"] = "native"
        requests.append(dict(requests[-1], completed_at=42, result_native_message_id="final"))
        start = time.perf_counter_ns()
        cpu = time.process_time_ns()
        rows = [write(db, direct, params) for params in requests]
        cpu_ms = (time.process_time_ns() - cpu) / 1e6
        elapsed = (time.perf_counter_ns() - start) / 1e6
        expected = [("s", "assistant", 1, p["completed_at"], "parent", len(p["parts_json"])) for p in requests]
        if rows != expected or write(db, direct, requests[-1]) is not None:
            raise ValueError("checkpoint row or repeated completion mismatch")
        if write(db, direct, dict(defaults, parts_json=blobs[-1])) is not None:
            raise ValueError("missing metadata overwrote stored fields")
        result, = db.execute("""SELECT json(parts_json) FROM chat_messages JOIN chat_sessions
            ON active_leaf_id=chat_messages.id AND session_id=chat_sessions.id
            WHERE completed_at=42 AND result_native_session_id='native'
            AND result_native_message_id='final' AND native_harness='acp'""").fetchall()
        if json.loads(result[0]) != parts or db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("stored message or index mismatch")
        return dict(cpuMs=cpu_ms, wallMs=elapsed, writes=len(rows),
                    logicalBytes=sum(r[-1] for r in rows), finalBytes=len(blobs[-1]))


def main():
    total = len(ORDERS) * len(ARMS) * len(SHAPES)
    run = orx_run.progress(total=total, phase="measure", unit="samples", interval=0)
    print("SQLite", sqlite3.sqlite_version, "Python", sys.version, "schema", hashlib.sha256(SCHEMA.encode()).hexdigest())
    step = 0
    for shape, count in SHAPES:
        blobs, parts = fixture(shape, count)
        print("INPUT", shape, count, hashlib.sha256(blobs[-1]).hexdigest())
        for block, order in enumerate(ORDERS):
            for position, index in enumerate(order):
                arm, indexed, direct = ARMS[index]
                metrics = measure(blobs, parts, indexed, direct)
                step += 1
                run.row("writesByCase", shape=shape, chunks=count, block=block, position=position, arm=arm, **metrics)
                run.step(step, verified=step)
        del blobs


if __name__ == "__main__":
    main()
