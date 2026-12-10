#!/usr/bin/env python3
"""
test_resolv_redirect.py - Unit tests for /etc/resolv.conf and /etc/hosts relative redirects.
"""
import os
import sys
import unittest

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PATCHES_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
sys.path.insert(0, os.path.join(PATCHES_DIR, "groups", "resolv"))

import resolv_redirect


class TestResolvRedirect(unittest.TestCase):
    def test_patches_resolv_and_hosts_while_ignoring_prose(self):
        raw = bytearray(
            b"prefix/etc/resolv.confhost"
            b"plan_model/etc/hostsnetmarshal"
            b"Resolution (modifying /etc/hosts, DNS settings)"
        )
        ok, info = resolv_redirect.apply(raw, dry_run=False)
        self.assertTrue(ok)
        self.assertEqual(info["status"], "patched")
        self.assertEqual(info["clean_count"], 1)
        self.assertEqual(info["hosts_clean_count"], 1)
        self.assertEqual(info["hosts_rejected_count"], 1)
        self.assertIn(b"prefixetc//resolv.confhost", raw)
        self.assertIn(b"plan_modeletc//hostsnetmarshal", raw)
        # Prose occurrence must stay untouched
        self.assertIn(b"(modifying /etc/hosts, DNS settings)", raw)

        # Idempotent second pass
        ok2, info2 = resolv_redirect.apply(raw, dry_run=False)
        self.assertTrue(ok2)
        self.assertEqual(info2["status"], "already_patched")

        # Strict verify pass
        ok3, info3 = resolv_redirect.apply(raw, verify=True)
        self.assertTrue(ok3)
        self.assertEqual(info3["status"], "verified")

    def test_synthetic_binary_without_hosts_still_passes(self):
        raw = bytearray(b"abc/etc/resolv.confdef")
        ok, info = resolv_redirect.apply(raw, dry_run=False)
        self.assertTrue(ok)
        self.assertEqual(info["status"], "patched")
        self.assertIn(b"abcetc//resolv.confdef", raw)
        ok_v, info_v = resolv_redirect.apply(raw, verify=True)
        self.assertTrue(ok_v)
        self.assertEqual(info_v["status"], "verified")


if __name__ == "__main__":
    unittest.main()
