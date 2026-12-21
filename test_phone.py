import os
from tempfile import TemporaryDirectory
from unittest import TestCase
from phone import export, PdfReader, value


class PhoneTest(TestCase):
    def test_half_minute_matches_mac(self):
        self.assertEqual(value(420.5, "min"), "7h 01m")


    def test_private_copy(self):
        rows = [{'date': f'2026-01-{i:02d}', 'values': {'Steps': i * 100, 'Sleep': 415}}
                for i in range(1, 15)]
        with TemporaryDirectory() as directory:
            path = os.path.join(directory, 'test.pdf')
            export(dict(saved='2026-01-15T12:00:00Z', rows=rows, code='sample'), path)
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
            r = PdfReader(path)
            self.assertTrue(r.is_encrypted)
            self.assertFalse(r.decrypt('wrong'))
            self.assertTrue(r.decrypt('sample'))
            self.assertEqual(len(r.pages), 15)
            self.assertIn('1,400', r.pages[1].extract_text())
            self.assertIn('6h 55m', r.pages[-1].extract_text())
