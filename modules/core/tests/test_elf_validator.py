#!/usr/bin/env python3
"""
test_elf_validator.py - Unit tests for ELF header, AArch64 architecture, and type verification.
"""
import unittest
import os
import sys

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
MODULE_ROOT = os.path.dirname(TESTS_DIR)
sys.path.insert(0, os.path.join(MODULE_ROOT, "validate"))

import elf_header
import elf_arch
import elf_compat
import checksum_checker

class TestElfValidator(unittest.TestCase):
    def setUp(self):
        self.loader_path = os.path.join(MODULE_ROOT, "glibc", "ld-linux-aarch64.so.1")
        self.archive_path = os.path.join(MODULE_ROOT, "pristine", "language_server.tar.gz")

    def test_01_valid_elf_loader(self):
        self.assertTrue(os.path.isfile(self.loader_path))
        self.assertTrue(elf_header.validate_elf_header(self.loader_path))
        self.assertTrue(elf_arch.validate_aarch64(self.loader_path))
        self.assertIn(elf_compat.validate_executable_type(self.loader_path), ("ET_DYN", "ET_EXEC"))

    def test_02_invalid_elf(self):
        with self.assertRaises(ValueError):
            elf_header.validate_elf_header(self.archive_path)

    def test_03_checksum_verification(self):
        expected_archive_sha = "ad26522bf8d1311152dabeb88d8a4f790e88c4485e114a6b2a2ab50b1d815c37"
        self.assertTrue(checksum_checker.verify_checksum(self.archive_path, expected_archive_sha))

    def test_04_validate_arch_x86_64_and_mismatch(self):
        import struct, tempfile
        fd, tmp_path = tempfile.mkstemp()
        try:
            hdr = bytearray(64)
            hdr[0:4] = b"\x7fELF"
            hdr[4] = 2
            hdr[5] = 1
            struct.pack_into("<HH", hdr, 16, 3, 62)  # ET_DYN, EM_X86_64
            os.write(fd, hdr)
            os.close(fd)
            self.assertTrue(elf_arch.validate_arch(tmp_path, "x86_64"))
            with self.assertRaises(ValueError):
                elf_arch.validate_aarch64(tmp_path)
            with self.assertRaises(ValueError):
                elf_arch.validate_arch(self.loader_path, "x86_64")
        finally:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)

if __name__ == "__main__":
    unittest.main()
