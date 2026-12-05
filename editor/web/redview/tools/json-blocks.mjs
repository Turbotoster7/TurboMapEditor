// SPDX-License-Identifier: GPL-3.0-only

// Walk the immediate values of a UTF-8 JSON array or object without making a
// string for the entire file. Each returned value is a slice of the input.
export function* jsonBlocks(bytes) {
    const space = byte => byte === 32 || byte === 9 || byte === 10 || byte === 13;
    let cursor = 0;
    const skip = () => { while (space(bytes[cursor])) cursor++; };
    skip();
    const open = bytes[cursor++];
    if (open !== 91 && open !== 123) throw new Error("Expected a JSON array or object.");
    const close = open === 91 ? 93 : 125;

    function skipString() {
        if (bytes[cursor++] !== 34) throw new Error("Expected a JSON string.");
        while (cursor < bytes.length) {
            const next = bytes[cursor++];
            if (next === 34) return;
            if (next === 92) cursor++;
        }
        throw new Error("Unterminated JSON string.");
    }

    skip();
    while (bytes[cursor] !== close) {
        let key;
        if (open === 123) {
            const start = cursor;
            skipString();
            key = JSON.parse(bytes.toString("utf8", start, cursor));
            skip();
            if (bytes[cursor++] !== 58) throw new Error("Expected a JSON member value.");
            skip();
        }
        const start = cursor;
        let depth = 0;
        while (cursor < bytes.length) {
            const next = bytes[cursor];
            if (depth === 0 && (next === close || next === 44 || space(next))) break;
            if (next === 34) {
                skipString();
                continue;
            }
            if (next === 91 || next === 123) depth++;
            if (next === 93 || next === 125) depth--;
            cursor++;
        }
        if (cursor === start || depth !== 0) throw new Error("Incomplete JSON value.");
        yield [key, bytes.subarray(start, cursor)];
        skip();
        if (bytes[cursor] === close) break;
        if (bytes[cursor++] !== 44) throw new Error("Expected a JSON separator.");
        skip();
        if (bytes[cursor] === close) throw new Error("Unexpected trailing JSON separator.");
    }
    cursor++;
    skip();
    if (cursor !== bytes.length) throw new Error("Unexpected data after the JSON value.");
}
