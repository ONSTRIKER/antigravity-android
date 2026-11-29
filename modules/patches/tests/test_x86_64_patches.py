#!/usr/bin/env python3
"""
test_x86_64_patches.py - Unit & integration tests for x86_64 syscall patching and pipeline skipping.
"""
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
PATCHES_ROOT = os.path.dirname(TESTS_DIR)
sys.path.insert(0, PATCHES_ROOT)
sys.path.insert(0, os.path.join(PATCHES_ROOT, "engine"))
sys.path.insert(0, os.path.join(PATCHES_ROOT, "groups", "syscalls"))
sys.path.insert(0, os.path.join(PATCHES_ROOT, "groups", "sigsys"))

import elf_scanner
import faccessat
import fchmodat
import pipeline
import sigsys_handler


def build_synthetic_x86_64_binary(
    faccessat_code: bytes = b"\x55\x48\x89\xe5\xb8\xb7\x01\x00\x00\xe8\x00\x00\x00\x00\x5d\xc3",
    fchmodat_code: bytes = b"\x55\x48\x89\xe5\xbf\xc4\x01\x00\x00\xe8\x00\x00\x00\x00\x5d\xc3",
    include_fchmodat: bool = True,
    include_sigsys: bool = True,
) -> bytearray:
    """Build a valid minimal x86_64 ELF64 binary with .text, .rodata (pclntab min_lc=1), and strings."""
    buf = bytearray(8192)
    buf[0:4] = elf_scanner.ELF_MAGIC
    buf[4] = 2  # ELFCLASS64
    buf[5] = 1  # ELFDATA2LSB
    buf[6] = 1  # EV_CURRENT
    struct.pack_into("<H", buf, 16, 3)  # ET_DYN (PIE)
    struct.pack_into("<H", buf, 18, elf_scanner.EM_X86_64)

    # Program header at 64
    struct.pack_into("<Q", buf, 32, 64)
    struct.pack_into("<H", buf, 54, 56)
    struct.pack_into("<H", buf, 56, 1)
    struct.pack_into("<II", buf, 64, 1, 5)
    struct.pack_into("<Q", buf, 64 + 8, 0x1000)
    struct.pack_into("<Q", buf, 64 + 32, 0x1000)

    # Section headers at 512: 0=NULL, 1=.text, 2=.rodata, 3=.shstrtab
    shstr = b"\x00.text\x00.rodata\x00.shstrtab\x00"
    buf[400:400 + len(shstr)] = shstr

    struct.pack_into("<Q", buf, 40, 512)
    struct.pack_into("<H", buf, 58, 64)
    struct.pack_into("<H", buf, 60, 4)
    struct.pack_into("<H", buf, 62, 3)

    # .text at 0x1000 (size 0x1000)
    struct.pack_into("<I", buf, 512 + 64, 1)
    struct.pack_into("<QQ", buf, 512 + 64 + 24, 0x1000, 0x1000)
    # .rodata at 0x2000 -> wait, make buf big enough or keep inside 8192
    # Wait: 0x1000..0x1800 = .text (2048 bytes), 0x1800..0x2000 = .rodata
    struct.pack_into("<QQ", buf, 512 + 64 + 24, 0x1000, 0x800)
    # .rodata
    struct.pack_into("<I", buf, 512 + 128, 7)
    struct.pack_into("<QQ", buf, 512 + 128 + 24, 0x1800, 0x800)
    # .shstrtab
    struct.pack_into("<I", buf, 512 + 192, 15)
    struct.pack_into("<QQ", buf, 512 + 192 + 24, 400, len(shstr))

    # Populate .text
    text_base = 0x1000
    facc_off = 0x100
    fchm_off = 0x200
    buf[text_base + facc_off:text_base + facc_off + len(faccessat_code)] = faccessat_code
    if include_fchmodat:
        buf[text_base + fchm_off:text_base + fchm_off + len(fchmodat_code)] = fchmodat_code
    if include_sigsys:
        buf[text_base + 0x300:text_base + 0x300 + len(sigsys_handler.TARGET)] = sigsys_handler.TARGET

    # Populate strings in .rodata (0x1800..0x1900)
    rodata = 0x1800
    s_resolv = b"/etc/resolv.conf\x00"
    s_bash = b"/bin/bash\x00"
    buf[rodata:rodata + len(s_resolv)] = s_resolv
    buf[rodata + 32:rodata + 32 + len(s_bash)] = s_bash

    # Populate pclntab at 0x1900 (min_lc=1, ptr_size=8)
    pcln = 0x1900
    funcname_off = 0x100  # 0x1a00
    pcln_off = 0x200      # 0x1b00
    nfunc = 3 if include_fchmodat else 2
    magic = struct.unpack("<I", b"\xf1\xff\xff\xff")[0]
    struct.pack_into(
        "<IBBBBQQQQQQQQ",
        buf,
        pcln,
        magic, 0, 0,
        1, 8,  # min_lc=1 (x86_64), ptr_size=8
        nfunc, 1, 0,
        funcname_off, 0x180, 0x190, 0x1a0, pcln_off,
    )

    ft = pcln + funcname_off
    pt = pcln + pcln_off
    ft_data = b"syscall.faccessat2\x00"
    if include_fchmodat:
        ft_data += b"syscall.fchmodat2\x00"
    ft_data += b"runtime.end\x00"
    buf[ft:ft + len(ft_data)] = ft_data

    # functab entries (<II: entry_off, _func_off relative to pt)
    if include_fchmodat:
        struct.pack_into("<II", buf, pt + 0, facc_off, 0x100)
        struct.pack_into("<II", buf, pt + 8, fchm_off, 0x120)
        struct.pack_into("<II", buf, pt + 16, 0x300, 0x140)
        struct.pack_into("<Ii", buf, pt + 0x100, facc_off, 0)
        struct.pack_into("<Ii", buf, pt + 0x120, fchm_off, len(b"syscall.faccessat2\x00"))
        struct.pack_into("<Ii", buf, pt + 0x140, 0x300, len(b"syscall.faccessat2\x00syscall.fchmodat2\x00"))
    else:
        struct.pack_into("<II", buf, pt + 0, facc_off, 0x100)
        struct.pack_into("<II", buf, pt + 8, 0x300, 0x120)
        struct.pack_into("<Ii", buf, pt + 0x100, facc_off, 0)
        struct.pack_into("<Ii", buf, pt + 0x120, 0x300, len(b"syscall.faccessat2\x00"))

    return buf


class TestX8664Patches(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="test_x64_patches_")

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_01_faccessat_x86_64_encodings(self):
        # mov eax, 439 -> mov eax, 269
        body_eax = bytearray(b"\x90\xb8\xb7\x01\x00\x00\xc3")
        status, off, c_old, c_new = faccessat.patch_in_body(bytes(body_eax), arch="x86_64")
        self.assertEqual((status, off, c_old, c_new), ("patch", 1, 1, 0))

        # mov edi, 439 -> mov edi, 269
        body_edi = bytearray(b"\x90\xbf\xb7\x01\x00\x00\xc3")
        status, off, c_old, c_new = faccessat.patch_in_body(bytes(body_edi), arch="x86_64")
        self.assertEqual((status, off, c_old, c_new), ("patch", 1, 1, 0))

        # Already patched
        body_done = bytes(b"\x90\xb8\x0d\x01\x00\x00\xc3")
        status, off, c_old, c_new = faccessat.patch_in_body(body_done, arch="x86_64")
        self.assertEqual((status, off, c_old, c_new), ("already", 1, 0, 1))

        # Ambiguous (2 occurrences)
        body_dup = bytes(b"\xb8\xb7\x01\x00\x00\xb8\xb7\x01\x00\x00")
        status, _, c_old, _ = faccessat.patch_in_body(body_dup, arch="x86_64")
        self.assertEqual(status, "ambiguous")
        self.assertEqual(c_old, 2)

    def test_02_fchmodat_x86_64_encodings(self):
        body_eax = bytes(b"\x90\xb8\xc4\x01\x00\x00\xc3")
        status, off, c_old, c_new = fchmodat.patch_in_body(body_eax, arch="x86_64")
        self.assertEqual((status, off, c_old, c_new), ("patch", 1, 1, 0))

        body_edi = bytes(b"\x90\xbf\xc4\x01\x00\x00\xc3")
        status, off, c_old, c_new = fchmodat.patch_in_body(body_edi, arch="x86_64")
        self.assertEqual((status, off, c_old, c_new), ("patch", 1, 1, 0))

    def test_03_ambiguous_records_diagnostics(self):
        # Unrecognized encoding containing raw 439 immediate
        buf = build_synthetic_x86_64_binary(faccessat_code=b"\x55\x90\x90\xb7\x01\x00\x00\xc3")
        ok, info = faccessat.apply(buf)
        self.assertFalse(ok)
        self.assertIn("diagnostics", info)
        self.assertIn("body_head_hex", info["diagnostics"][0])
        self.assertEqual(info["diagnostics"][0]["arch"], "x86_64")

    def test_04_full_x86_64_pipeline(self):
        bin_path = os.path.join(self.tmp_dir, "language_server_x86_64")
        manifest_path = os.path.join(self.tmp_dir, "report.json")
        buf = build_synthetic_x86_64_binary()
        with open(bin_path, "wb") as f:
            f.write(buf)

        ok = pipeline.run_pipeline(bin_path, dry_run=False, allow_missing=False, manifest_path=manifest_path)
        self.assertTrue(ok)

        with open(manifest_path, "r", encoding="utf-8") as f:
            rep = json.load(f)
        statuses = {g["name"]: g["status"] for g in rep["groups"]}
        self.assertEqual(statuses["cli_gate"], "skipped_arm64_only")
        self.assertEqual(statuses["enterprise_auth"], "skipped_arm64_only")
        self.assertEqual(statuses["sigill_handler"], "skipped_arm64_only")
        self.assertEqual(statuses["crash_suppressor"], "skipped_arm64_only")
        self.assertEqual(statuses["faccessat"], "patched")
        self.assertEqual(statuses["fchmodat"], "patched")
        self.assertEqual(statuses["sigsys"], "patched")
        self.assertEqual(statuses["resolv_redirect"], "patched")
        self.assertEqual(statuses["pty_shell"], "patched")

        with open(bin_path, "rb") as f:
            patched = f.read()
        self.assertIn(b"\xb8\x0d\x01\x00\x00", patched)
        self.assertNotIn(b"\xb8\xb7\x01\x00\x00", patched)
        self.assertIn(b"\xbf\x0c\x01\x00\x00", patched)
        self.assertNotIn(b"\xbf\xc4\x01\x00\x00", patched)
        self.assertIn(sigsys_handler.REPLACEMENT, patched)
        self.assertNotIn(sigsys_handler.TARGET, patched)
        self.assertIn(b"etc//resolv.conf", patched)
        self.assertIn(b"/bin///sh", patched)

        # Verify & idempotency
        self.assertTrue(pipeline.run_pipeline(bin_path, verify=True, allow_missing=False))
        self.assertTrue(pipeline.run_pipeline(bin_path, dry_run=False, allow_missing=False))

    def test_05_sigsys_handler_x86_64(self):
        buf = bytearray(sigsys_handler.TARGET)
        self.assertEqual(len(sigsys_handler.TARGET), len(sigsys_handler.REPLACEMENT))

        ok, info = sigsys_handler.apply(buf)
        self.assertTrue(ok)
        self.assertEqual(info["status"], "patched")
        self.assertEqual(bytes(buf), sigsys_handler.REPLACEMENT)

        ok_verify, info_verify = sigsys_handler.apply(buf, verify=True)
        self.assertTrue(ok_verify)
        self.assertEqual(info_verify["status"], "verified")

        ok_again, info_again = sigsys_handler.apply(buf)
        self.assertTrue(ok_again)
        self.assertEqual(info_again["status"], "already_patched")


if __name__ == "__main__":
    unittest.main()
