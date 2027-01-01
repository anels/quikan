// While the editor is open beside the page, a click on a task's checkbox changes its line there.

(function () {
    'use strict';

    const P = window.QuikanParts;
    const S = P.state;
    const { postToHost } = P;

    // Match marked's task suffix, including when quotes nest inside list items.
    // Missing one could let a fenced example take its place in the line map.
    const TASK = /^\s*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+)*?(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+\S/;

    let source = '';
    let editable = false;
    // The line each clickable checkbox was drawn from.
    let lineOf = new Map();
    let clickedLine = null;

    // Which line a box has is not known from the page, so the tasks of a block are matched with
    // its lines in order. When the two differ, as with a sample task in a code block, a click
    // could change the wrong line, and the boxes of that block stay off.
    function updateTasks(markdown) {
        if (markdown !== undefined) { source = markdown; }
        const content = document.getElementById('content');
        const boxes = content.querySelectorAll('li input[type="checkbox"]:is([disabled], [data-quikan-task])');
        lineOf = new Map();
        if (editable && boxes.length > 0) { findLines(content, boxes); }
        for (const box of boxes) {
            const line = lineOf.get(box);
            if (box.disabled === (line !== undefined)) {
                box.disabled = line === undefined;
                box.toggleAttribute('data-quikan-task', line !== undefined);
            }
            // The redraw after a click took the focus away with the old box.
            if (line !== undefined && line === clickedLine && document.hasFocus() && document.activeElement === document.body) {
                box.focus({ preventScroll: true });
            }
        }
        clickedLine = null;
    }

    function findLines(content, boxes) {
        const lines = source.split('\n');
        const entryOf = new Map(S.blockLineMap.map(function (entry) { return [entry.el, entry]; }));
        const blocks = new Map();
        for (const box of boxes) {
            let el = box;
            while (el.parentElement !== content) { el = el.parentElement; }
            const entry = entryOf.get(el);
            if (!entry) { continue; }
            if (!blocks.has(entry.block)) { blocks.set(entry.block, { start: entry.start, end: entry.end, tasks: entry.tasks, drawn: [] }); }
            blocks.get(entry.block).drawn.push(box);
        }
        for (const { start, end, tasks, drawn } of blocks.values()) {
            if (!tasks || tasks.length !== drawn.length) { continue; }
            const written = [];
            for (let line = start; line <= end; line++) {
                const task = TASK.exec(lines[line]);
                if (task) { written.push({ line: line, checked: task[1] !== ' ' }); }
            }
            const isSame = written.length === drawn.length && written.every(function (task, i) {
                // Outer list and quote prefixes have already been removed by the lexer.
                return lines[task.line].trimEnd().endsWith(tasks[i])
                    && task.checked === drawn[i].hasAttribute('checked');
            });
            if (isSame) { drawn.forEach(function (box, i) { lineOf.set(box, written[i].line); }); }
        }
    }

    function setTasksEditable(value) {
        if (value === editable) { return; }
        editable = value;
        updateTasks();
    }

    document.addEventListener('click', function (e) {
        const line = lineOf.get(e.target);
        if (line === undefined) { return; }
        // The page shows the source: the box changes when the new text is drawn.
        e.preventDefault();
        clickedLine = line;
        postToHost('taskToggled', { line: line, text: source.split('\n')[line], checked: !e.target.hasAttribute('checked') });
    });

    Object.assign(P, { setTasksEditable, updateTasks });

})();
