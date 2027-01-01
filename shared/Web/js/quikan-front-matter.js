// The metadata block at the top of a file, and the table that shows it on request.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;

    // The leading `---` block with its last line end, and the lines inside it, or null.
    // Only a closed block at the very top that reads as YAML counts (no blank
    // first line, at least one "key:"); a document that opens with a thematic
    // break keeps rendering as such.
    function frontMatterOf(markdown) {
        const block = /^---[ \t]*\n(?![ \t]*\n)([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(markdown);
        return block && /^[^\s#-][^\n]*?:(?:[ \t]|$)/m.test(block[1]) ? { raw: block[0], yaml: block[1] } : null;
    }

    const QUOTED = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*(?:#.*)?$/;

    // A value on one line as text. What is not plain or quoted text stays as written.
    function scalarText(value) {
        const quoted = QUOTED.exec(value);
        if (!quoted) { return value.replace(/(?:^|[ \t])#.*$/, '').trim(); }
        const inner = quoted[1].slice(1, -1);
        if (value[0] === "'") { return inner.replace(/''/g, "'"); }
        // YAML has a few escapes that JSON lacks; text with one stays as written.
        try { return JSON.parse(quoted[1]); } catch { return inner; }
    }

    // The items of `[a, "b"]`, or null for a list with anything but text in it.
    function flowItems(value) {
        if (!value.startsWith('[')) { return null; }
        const items = [];
        // A quoted or a plain item, or none, as before the `]` of `[a, ]`. No two parts can
        // match the same blanks: a long run of them would take minutes.
        const item = /[ \t]*(?:("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*|([^,[\]{}"' \t][^,[\]{}]*)?)([,\]])/y;
        item.lastIndex = 1;
        let found;
        do {
            found = item.exec(value);
            if (!found) { return null; }
            const text = found[1] || found[2];
            if (text) { items.push(scalarText(text)); }
        } while (found[3] === ',');
        return /^[ \t]*(?:#.*)?$/.test(value.slice(item.lastIndex)) ? items : null;
    }

    // The items of a list of `- text` lines, or null for any other lines.
    function blockItems(lines) {
        const items = lines.filter(function (line) { return /^[ \t]*[^\s#]/.test(line); })
            .map(function (line) { return /^[ \t]*-[ \t]+(.*)$/.exec(line); });
        const isText = function (item) {
            return item !== null && (QUOTED.test(item[1]) || !/^[-[{&*!|>?]|:(?:[ \t]|$)/.test(item[1]));
        };
        return items.length > 0 && items.every(isText) ? items.map(function (item) { return scalarText(item[1]); }) : null;
    }

    function withoutIndent(lines) {
        const indent = lines.filter(function (line) { return line.trim() !== ''; })
            .reduce(function (least, line) { return Math.min(least, /^[ \t]*/.exec(line)[0].length); }, Infinity);
        return lines.map(function (line) { return line.slice(indent); }).join('\n').trimEnd();
    }

    function valueText(value, lines) {
        if (lines.length === 0) {
            const items = flowItems(value);
            return items ? items.join(', ') : scalarText(value);
        }
        const text = withoutIndent(lines);
        if (/^\|[-+]?$/.test(value)) { return text; }
        // A folded text: a line end is a space, a blank line a new line.
        if (/^>[-+]?$/.test(value)) { return text.replace(/\n+/g, function (ends) { return ends.length === 1 ? ' ' : ends.slice(1); }); }
        const items = value === '' ? blockItems(lines) : null;
        if (items) { return items.join(', '); }
        return value === '' ? text : value + '\n' + text;
    }

    // Not a YAML parser: [key, text] of each top-level entry, where a value that is more than text
    // or a list of texts is its source. Null when the lines do not split into entries.
    function frontMatterRows(yaml) {
        const entries = [];
        for (const line of yaml.split('\n')) {
            if (line.startsWith('#')) { continue; }
            const isInside = /^(?:[ \t]|-(?:[ \t]|$)|$)/.test(line);
            if (isInside && entries.length > 0) {
                entries[entries.length - 1].lines.push(line);
                continue;
            }
            const entry = /^("[^"]*"|'[^']*'|[^\s#?:-][^\n]*?):(?:[ \t]+(.*))?$/.exec(line);
            if (entry) {
                const value = (entry[2] || '').trim();
                entries.push({ key: scalarText(entry[1]), value: value.startsWith('#') ? '' : value, lines: [] });
            } else if (line.trim() !== '') {
                return null;
            }
        }
        return entries.map(function (entry) {
            while (entry.lines.length > 0 && entry.lines[entry.lines.length - 1].trim() === '') { entry.lines.pop(); }
            return [entry.key, valueText(entry.value, entry.lines)];
        });
    }

    let shownTable = null;
    let shownYaml = null;

    // Puts the table before #content, or takes it away for null. It is no block of the page: a
    // reading position counts those. Values are set as text, never as HTML.
    // Returns whether the page changed.
    function showFrontMatter(yaml) {
        if (yaml === shownYaml) { return false; }
        if (shownTable) { shownTable.remove(); }
        shownYaml = yaml;
        shownTable = null;
        if (yaml === null) { return true; }
        shownTable = document.createElement('table');
        shownTable.className = 'quikan-front-matter';
        const body = shownTable.createTBody();
        (frontMatterRows(yaml) || [[null, yaml]]).forEach(function (entry) {
            const row = body.insertRow();
            if (entry[0] !== null) {
                const head = document.createElement('th');
                head.scope = 'row';
                head.textContent = entry[0];
                row.appendChild(head);
            }
            row.insertCell().textContent = entry[1];
        });
        document.getElementById('content').before(shownTable);
        return true;
    }

    const shownFrontMatter = function () { return shownTable; };

    // Where the table ends in the view; not above 0 when it is out of view or not shown.
    function frontMatterBottom() { return shownTable ? shownTable.getBoundingClientRect().bottom : 0; }

    // Takes effect from the next setContent, as setMathOptions does.
    function setFrontMatterShown(shown) { S.frontMatterShown = shown === true; }

    Object.assign(P, {
        frontMatterBottom, frontMatterOf, setFrontMatterShown, showFrontMatter, shownFrontMatter
    });

})();
