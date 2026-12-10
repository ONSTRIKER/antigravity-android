"""
resolv_redirect.py - Relative resolver path patches for Android (in-place, exact length):
  1. /etc/resolv.conf -> etc//resolv.conf (16 bytes)
  2. /etc/hosts       -> etc//hosts       (10 bytes, Go net/hosts.go hostsFilePath)

Redirecting both files lets NetworkConfigWriter materialize active-network DNS
and IPv4-only Wi-Fi hosts entries under files/etc/, preventing gRPC-Go
StreamAudioTranscription (voice-to-text) from dialing unreachable IPv6 AAAA
records on IPv4-only Wi-Fi networks (both ARM64 and x86_64).
"""
from typing import Tuple, Dict, Any, List, Union

TARGET = b"/etc/resolv.conf"
REPLACEMENT = b"etc//resolv.conf"
ADJACENT_REJECT = b"/.\\"
EXPECTED_COUNT = 1

HOSTS_TARGET = b"/etc/hosts"
HOSTS_REPLACEMENT = b"etc//hosts"
# Reject prose mentions like "(modifying /etc/hosts, DNS settings)" and subpath joins.
HOSTS_ADJACENT_REJECT = b"/.\\ ,"
HOSTS_EXPECTED_COUNT = 1

def _scan_pattern(data: Union[bytes, bytearray, memoryview], target: bytes, replacement: bytes, reject: bytes) -> Tuple[List[int], List[int], List[int]]:
    clean = []
    rejected = []
    pos = 0
    while True:
        pos = data.find(target, pos)
        if pos < 0:
            break
        prev_b = data[pos - 1] if pos > 0 else None
        next_b = data[pos + len(target)] if pos + len(target) < len(data) else None
        adjacent = (prev_b is not None and bytes([prev_b]) in reject) or (
            next_b is not None and bytes([next_b]) in reject)
        (rejected if adjacent else clean).append(pos)
        pos += len(target)

    repl = []
    pos = 0
    while True:
        pos = data.find(replacement, pos)
        if pos < 0:
            break
        repl.append(pos)
        pos += len(replacement)
    return clean, rejected, repl

def scan(data: Union[bytes, bytearray, memoryview]) -> Tuple[List[int], List[int], List[int]]:
    return _scan_pattern(data, TARGET, REPLACEMENT, ADJACENT_REJECT)

def scan_hosts(data: Union[bytes, bytearray, memoryview]) -> Tuple[List[int], List[int], List[int]]:
    return _scan_pattern(data, HOSTS_TARGET, HOSTS_REPLACEMENT, HOSTS_ADJACENT_REJECT)

def apply(data: bytearray, verify: bool = False, dry_run: bool = False, allow_missing: bool = False) -> Tuple[bool, Dict[str, Any]]:
    clean, rejected, repl = scan(data)
    total = len(clean) + len(repl)

    h_clean, h_rejected, h_repl = scan_hosts(data)
    h_total = len(h_clean) + len(h_repl)

    info = {
        "name": "resolv_redirect",
        "expected": EXPECTED_COUNT,
        "clean_count": len(clean),
        "rejected_count": len(rejected),
        "replacement_count": len(repl),
        "clean_offsets": [hex(x) for x in clean],
        "replacement_offsets": [hex(x) for x in repl],
        "hosts_clean_count": len(h_clean),
        "hosts_rejected_count": len(h_rejected),
        "hosts_replacement_count": len(h_repl),
        "hosts_clean_offsets": [hex(x) for x in h_clean],
        "hosts_replacement_offsets": [hex(x) for x in h_repl],
    }

    if total == 0:
        if allow_missing:
            info["status"] = "skipped_missing"
            return True, info
        info["status"] = "missing_signature"
        return False, info

    if total != EXPECTED_COUNT:
        info["status"] = f"unexpected_count_{total}"
        return False, info

    # Hosts redirect is enforced whenever Go's /etc/hosts constant is present (real binaries),
    # and skipped gracefully on minimal synthetic test fixtures without /etc/hosts.
    hosts_present = h_total > 0
    if hosts_present and h_total != HOSTS_EXPECTED_COUNT:
        info["status"] = f"unexpected_hosts_count_{h_total}"
        return False, info

    if verify:
        ok = (len(clean) == 0 and len(repl) == EXPECTED_COUNT)
        if hosts_present:
            ok = ok and (len(h_clean) == 0 and len(h_repl) == HOSTS_EXPECTED_COUNT)
        info["status"] = "verified" if ok else "unverified"
        return ok, info

    if len(clean) == 0 and (not hosts_present or len(h_clean) == 0):
        info["status"] = "already_patched"
        return True, info

    if not dry_run:
        for pos in clean:
            data[pos:pos + len(REPLACEMENT)] = REPLACEMENT
        if hosts_present:
            for pos in h_clean:
                data[pos:pos + len(HOSTS_REPLACEMENT)] = HOSTS_REPLACEMENT
        info["status"] = "patched"
    else:
        info["status"] = "dry_run"

    return True, info
