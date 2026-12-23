"""Bounded, process-local live progress. Never persisted to PostgreSQL."""
from threading import Lock
from time import monotonic

_lock = Lock()
_entries = {}
TTL = 180
LIMIT = 256


def _prune(now):
    for key, entry in list(_entries.items()):
        if entry["expires"] <= now:
            _entries.pop(key, None)


def update(job_id, device_id, owner, reply, events, sequence):
    now = monotonic()
    with _lock:
        _prune(now)
        old = _entries.get(job_id)
        if old and (sequence is not None and old["sequence"] is not None and sequence <= old["sequence"]):
            return
        if old and sequence is None and len(reply) < len(old["reply"]):
            return
        if len(_entries) >= LIMIT and job_id not in _entries:
            _entries.pop(min(_entries, key=lambda key: _entries[key]["expires"]), None)
        _entries[job_id] = {"owner": owner, "device": device_id, "reply": reply,
                            "events": events, "sequence": sequence, "expires": now + TTL}


def get(job_id, owner):
    with _lock:
        _prune(monotonic())
        entry = _entries.get(job_id)
        if entry and entry["owner"] == owner:
            return {"reply": entry["reply"], "events": entry["events"]}
    return None


def clear(job_id):
    with _lock:
        _entries.pop(job_id, None)


def clear_device(device_id):
    with _lock:
        for job_id, entry in list(_entries.items()):
            if entry["device"] == device_id:
                _entries.pop(job_id, None)
