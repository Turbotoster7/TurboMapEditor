"""Read the index of a local .redview package without loading its payloads."""
import json
import re
import struct
from functools import lru_cache

ENTRY = re.compile(
    r"(?:catalogue\.json\.gz|heights\.bin\.gz|height/[a-f0-9]{32}\.gz"
    r"|mesh/[a-f0-9]{32}\.bin|texture/[a-f0-9]{32}\.png)"
)
REQUIRED = {"catalogue.json.gz", "heights.bin.gz"}


@lru_cache(maxsize=2)
def index(path, size, mtime_ns):
    # The file metadata is part of the cache key so replacing an export refreshes it.
    with open(path, "rb") as package:
        header = package.read(12)
        if len(header) != 12 or header[:8] != b"RVWMAP01":
            raise ValueError("The preview file is not a .redview package.")
        length, = struct.unpack("<I", header[8:])
        if not 0 < length <= min(size - 12, 4 * 1024 ** 2 - 12):
            raise ValueError("The preview map index is invalid.")
        rows = json.loads(package.read(length))
    if not isinstance(rows, list) or len(rows) > 65535:
        raise ValueError("The preview map index is invalid.")

    files = {}
    offset = 12 + length
    for row in rows:
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError("The preview map index is invalid.")
        name, count = row
        if (not isinstance(name, str) or not ENTRY.fullmatch(name) or name in files
                or type(count) is not int or not 0 < count <= size - offset):
            raise ValueError("The preview map index is invalid.")
        files[name] = (offset, count)
        offset += count
    if offset != size or not REQUIRED.issubset(files):
        raise ValueError("The preview map is incomplete.")
    return files
