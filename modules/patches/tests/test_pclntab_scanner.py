#!/usr/bin/env python3
"""
test_pclntab_scanner.py - Unit test for AArch64 MOVZ encoding.
"""
import unittest
import os
import sys

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
PATCHES_ROOT = os.path.dirname(TESTS_DIR)
sys.path.insert(0, os.path.join(PATCHES_ROOT, "engine"))

import pclntab_scanner

class TestPclntabScanner(unittest.TestCase):
    def test_01_encode_movz_x0(self):
        # 439 (0x1b7): MOVZ X0, #439 -> 0xd28036e0 (LE: e0 36 80 d2)
        enc_439 = pclntab_scanner.encode_movz_x0(439)
        self.assertEqual(enc_439, bytes.fromhex("e03680d2"))

        # 48 (0x30): MOVZ X0, #48 -> 0xd2800600 (LE: 00 06 80 d2)
        enc_48 = pclntab_scanner.encode_movz_x0(48)
        self.assertEqual(enc_48, bytes.fromhex("000680d2"))

        # 452 (0x1c4): MOVZ X0, #452 -> 0xd2803880 (LE: 80 38 80 d2)
        enc_452 = pclntab_scanner.encode_movz_x0(452)
        self.assertEqual(enc_452, bytes.fromhex("803880d2"))

        # 53 (0x35): MOVZ X0, #53 -> 0xd28006a0 (LE: a0 06 80 d2)
        enc_53 = pclntab_scanner.encode_movz_x0(53)
        self.assertEqual(enc_53, bytes.fromhex("a00680d2"))

    def test_02_find_function_direct_and_cache(self):
        import struct
        data = bytearray(1024)
        # funcnametab at 200
        data[200:213] = b"runtime.main\x00"
        data[213:232] = b"syscall.faccessat2\x00"

        # pt at 400 with 3 entries
        struct.pack_into("<II", data, 400, 0x1000, 100)
        struct.pack_into("<II", data, 408, 0x2000, 120)
        struct.pack_into("<II", data, 416, 0x2500, 0)

        # _func records at 500 and 520
        struct.pack_into("<Ii", data, 500, 0x1000, 0)
        struct.pack_into("<Ii", data, 520, 0x2000, 13)

        pcln = {"pcln_base": 0, "funcname_off": 200, "pcln_off": 400, "nfunc": 3}
        found = pclntab_scanner.find_function(data, pcln, "syscall.faccessat2")
        self.assertEqual(found, (0x2000, 0x500))

        # Check cache
        self.assertIn("_cache", pcln)
        self.assertEqual(pcln["_cache"]["syscall.faccessat2"], (0x2000, 0x500))

        # Non-existent function
        not_found = pclntab_scanner.find_function(data, pcln, "non.existent.func")
        self.assertIsNone(not_found)
        self.assertIsNone(pcln["_cache"]["non.existent.func"])

    def test_03_find_pclntab_min_lc_1_and_4(self):
        import struct

        def make_buf(min_lc: int) -> bytearray:
            buf = bytearray(2048)
            pos = 512
            magic = struct.unpack("<I", b"\xf1\xff\xff\xff")[0]
            struct.pack_into(
                "<IBBBBQQQQQQQQ",
                buf,
                pos,
                magic,
                0,
                0,
                min_lc,
                8,   # ptr_size
                2,   # nfunc
                1,   # nfiles
                0,   # textStart
                200, # funcname_off
                250, # cu_off
                300, # filetab_off
                350, # pctab_off
                400, # pcln_off
            )
            return buf

        p1 = pclntab_scanner.find_pclntab(make_buf(1), 0, 2048)
        self.assertIsNotNone(p1)
        self.assertEqual(p1["nfunc"], 2)

        p4 = pclntab_scanner.find_pclntab(make_buf(4), 0, 2048)
        self.assertIsNotNone(p4)
        self.assertEqual(p4["nfunc"], 2)

        self.assertIsNone(pclntab_scanner.find_pclntab(make_buf(2), 0, 2048))

if __name__ == "__main__":
    unittest.main()
