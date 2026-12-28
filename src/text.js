export function count(number, noun) {
    return `${number} ${noun}${number === 1 ? '' : 's'}`;
}

export function table(rows) {
    const cleanRows = rows.map((row) => row.map(withoutControlCharacters));
    const widths = cleanRows[0].map((_, column) => Math.max(...cleanRows.map((row) => row[column].length)));

    return cleanRows
        .map((row) =>
            row
                .map((cell, column) => cell.padEnd(widths[column]))
                .join('  ')
                .trimEnd(),
        )
        .join('\n');
}

/** Names come from the API and could contain terminal codes or line breaks. */
export function withoutControlCharacters(text) {
    return String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
}
