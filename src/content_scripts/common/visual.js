import Trie from './trie';
import { RUNTIME, dispatchSKEvent, runtime } from './runtime.js';
import Mode from './mode';
import KeyboardUtils from './keyboardUtils';
import {
    actionWithSelectionPreserved,
    dispatchMouseEvent,
    filterAncestors,
    flashPressedLink,
    getBrowserName,
    getTextNodes,
    getTextRect,
    getVisibleElements,
    getWordUnderCursor,
    locateFocusNode,
    scrollIntoViewIfNeeded,
    setSanitizedContent,
    tabOpenLink,
} from './utils.js';

// letters the browser's find folds that have no Unicode decomposition to strip
const FOLDED_LETTERS = { "ß": "ss", "ẞ": "SS" };
const FOLDED_LETTER = new RegExp(`[${Object.keys(FOLDED_LETTERS).join("")}]`, "u");

// a query with one of FOLDED_LETTERS counts as accented, so `ß` finds only `ß`
function hasDiacritics(str) {
    return FOLDED_LETTER.test(str) || /\p{M}/u.test(str.normalize("NFD"));
}

/**
 * Strip diacritics from `str` for matching.
 *
 * `starts[i]` is the offset in `str` of the character that `text[i]` came from,
 * with one extra entry for the end, so a match `[s, e)` in `text` is
 * `[starts[s], starts[e])` in `str`. Ending on the NEXT kept character's offset
 * means a combining mark after the last matched letter is highlighted with it.
 *
 * Only characters whose decomposition has a mark are replaced: a character
 * that decomposes into other letters (Hangul syllables into jamo) is kept
 * whole, or a query typed in its composed form would no longer match it.
 */
function foldDiacritics(str) {
    if (!hasDiacritics(str)) {
        return { text: str, starts: null };
    }
    let text = "";
    const starts = [];
    let offset = 0;
    for (const ch of str) {
        const nfd = ch.normalize("NFD");
        const stripped = nfd.replace(/\p{M}/gu, "");
        const kept = FOLDED_LETTERS[ch] ?? (stripped.length < nfd.length ? stripped : ch);
        for (let i = 0; i < kept.length; i++) {
            starts.push(offset);
        }
        text += kept;
        offset += ch.length;
    }
    starts.push(offset);
    return { text, starts };
}

// whether folded offset `i` falls between two characters folded from one letter
function splitsLetter(starts, i) {
    return i > 0 && i < starts.length - 1 && starts[i] === starts[i - 1];
}

function createVisual(clipboard, hints) {
    var self = new Mode("Visual");

    self.addEventListener('keydown', function(event) {
        if (visualf) {
            var exitf = false;
            event.sk_stopPropagation = true;
            event.sk_suppressed = true;

            var chr = seekChar(event.sk_keyName);
            if (chr) {
                visualSeek(visualf, chr);
                lastF = [visualf, chr];
                exitf = true;
            } else if (Mode.isSpecialKeyOf("<Esc>", event.sk_keyName)) {
                exitf = true;
            }

            if (exitf) {
                self.statusLine = self.name + " - " + status[state];
                Mode.showStatus();
                visualf = 0;
            }
        } else if (event.sk_keyName.length) {
            Mode.handleMapKey.call(self, event);
            if (event.sk_stopPropagation) {
                event.sk_suppressed = true;
            } else if (Mode.isSpecialKeyOf("<Esc>", event.sk_keyName)) {
                if (state > 1) {
                    self.hideCursor();
                    selection.collapse(selection.anchorNode, selection.anchorOffset);
                    self.showCursor();
                } else {
                    self.visualClear();
                    self.exit();
                }
                if (state > 0) {
                    state--;
                }
                _onStateChange();
                event.sk_stopPropagation = true;
                event.sk_suppressed = true;
            }
        }
    });
    self.addEventListener('scroll', function(event) {
        matches.forEach(function(m) {
            const r = getTextRect(m[0], m[1])[0];
            m[2].forEach((mi) => {
                mi.style.left = document.scrollingElement.scrollLeft + r.left + 'px';
                mi.style.top = document.scrollingElement.scrollTop + r.top + 'px';
            });
        });
    });

    self.addEventListener('click', function(event) {
        switch (selection.type) {
            case "None":
                self.hideCursor();
                state = 0;
                break;
            case "Caret":
                if (state === 0) {
                    self.hideCursor();
                    state = 1;
                    self.showCursor();
                }
                break;
            case "Range":
                if (state !== 2) {
                    self.hideCursor();
                    state = 2;
                    self.showCursor();
                }
                break;
        }
        _onStateChange();
    });

    self.addEventListener('resize', function(event) {
        if (runtime.conf.lastQuery) {
            self.visualUpdate(runtime.conf.lastQuery);
        }
        if (matches[currentOccurrence]) {
            select(matches[currentOccurrence]);
        }
    });
    let selectionMark_ = null;
    const clearSelectionMark = () => {
        if (selectionMark_) {
            selectionMark_.forEach((m) => {
                m.remove();
            });
        }
    };
    self.addEventListener('selectionchange', function(event) {
        clearSelectionMark();
        selectionMark_ = createSelectionMark(selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset);
    });

    self.mappings = new Trie();
    self.map_node = self.mappings;
    self.repeats = "";
    self.mappings.add("l", {
        annotation: "forward character",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("h", {
        annotation: "backward character",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("j", {
        annotation: "forward line",
        feature_group: 9,
        repeatNoThrottling: true,
        code: modifySelection
    });
    self.mappings.add("k", {
        annotation: "backward line",
        feature_group: 9,
        repeatNoThrottling: true,
        code: modifySelection
    });
    self.mappings.add("w", {
        annotation: "forward word",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("W", {
        annotation: "forward WORD",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("e", {
        annotation: "forward endofword",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("E", {
        annotation: "forward endofWORD",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("b", {
        annotation: "backward word",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("B", {
        annotation: "backward WORD",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add(")", {
        annotation: "forward sentence",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("(", {
        annotation: "backward sentence",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("}", {
        annotation: "forward paragraphboundary",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("{", {
        annotation: "backward paragraphboundary",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("0", {
        annotation: "backward lineboundary",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("$", {
        annotation: "forward lineboundary",
        feature_group: 9,
        code: modifySelection
    });
    self.mappings.add("G", {
        annotation: "forward documentboundary",
        feature_group: 9,
        code: function() {
            document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight;
            if (getBrowserName() !== "Firefox") {
                modifySelection();
            } else {
                self.hideCursor();
                selection.setPosition(document.body.lastChild, 0);
                self.showCursor();
            }
            if (matches.length) {
                currentOccurrence = matches.length - 1;
                dispatchSKEvent("front", ['showStatus', [undefined, undefined, currentOccurrence + 1 + ' / ' + matches.length]]);
            }
        }
    });
    self.mappings.add("gg", {
        annotation: "backward documentboundary",
        feature_group: 9,
        code: function() {
            // there may be some fixed-position div for navbar on top on some pages.
            // so scrollIntoView can not send us top, as it's already in view.
            // explicitly set scrollTop 0 here.
            document.scrollingElement.scrollTop = 0;
            currentOccurrence = 0;
            if (matches.length) {
                dispatchSKEvent("front", ['showStatus', [undefined, undefined, currentOccurrence + 1 + ' / ' + matches.length]]);
            }

            if (getBrowserName() !== "Firefox") {
                modifySelection();
            } else {
                self.hideCursor();
                selection.setPosition(document.body.firstChild, 0);
                self.showCursor();
            }
        }
    });

    self.mappings.add("o", {
        annotation: "Go to Other end of highlighted text",
        feature_group: 9,
        code: function() {
            self.hideCursor();
            _swapAnchors();
            self.showCursor();
        }
    });
    function _swapAnchors() {
        var pos = [selection.anchorNode, selection.anchorOffset];
        selection.collapse(selection.focusNode, selection.focusOffset);
        selection.extend(pos[0], pos[1]);
    }
    // a delimiter table, indexed in both directions
    function _pairTable(pairs) {
        var openers = {};       // closing char -> opening char
        for (var k in pairs) {
            openers[pairs[k]] = k;
        }
        return { close: pairs, open: openers };
    }
    var _quotes = _pairTable({
        '"': '"',
        "'": "'",
        "‘": "’",
        "“": "”",
        "‚": "‘",   // German single
        "„": "“",   // German double
        "「": "」",
        "『": "』"
    });
    var _brackets = _pairTable({
        "(": ")",
        "[": "]",
        "{": "}",
        "（": "）",
        "【": "】",
        "《": "》"
    });
    // if text[i] closes an earlier delimiter, the index of that opener, else -1
    function _openerOf(t, text, i) {
        var c = text[i], open = t.open[c];
        if (open === undefined || open === c) {
            // symmetric delimiters are indistinguishable, so they always count as openers
            return -1;
        }
        for (var depth = 1, j = i - 1; j >= 0; j--) {
            if (text[j] === c) depth++;
            else if (text[j] === open && --depth === 0) return j;
        }
        return -1;
    }
    // the index of the delimiter closing the one opened at i, or -1
    function _closerOf(t, text, i) {
        var open = text[i], close = t.close[open];
        if (close === undefined) {
            return -1;
        }
        if (close === open) {
            return text.indexOf(close, i + 1);
        }
        for (var depth = 1, j = i + 1; j < text.length; j++) {
            if (text[j] === open) depth++;
            else if (text[j] === close && --depth === 0) return j;
        }
        return -1;
    }
    // the innermost delimited part containing cursor, as [openIndex, closeIndex]
    function _pairedPartAt(t, text, cursor) {
        for (var i = Math.min(cursor, text.length - 1); i >= 0; i--) {
            var open = _openerOf(t, text, i);
            if (open >= 0) {
                // text[i] closes a part: only a cursor sitting on it counts as inside
                if (i === cursor) return [open, i];
                i = open;       // otherwise skip the whole part and keep looking outward
                continue;       // (the loop's i-- steps past the opener)
            }
            if (text[i] in t.close) {
                var close = _closerOf(t, text, i);
                if (close >= 0) return [i, close];
            }
        }
        return null;
    }
    // the closest non-inline ancestor, which bounds the search for a custom unit
    function _blockAncestorOf(node) {
        var e = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        while (e && e !== document.body && getComputedStyle(e).display === "inline") {
            e = e.parentElement;
        }
        return e || document.body;
    }
    function _flattenText(root) {           // [text, [[node, startIndex], ...]]
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
        var text = "", nodes = [], node;
        while ((node = walker.nextNode())) {
            nodes.push([node, text.length]);
            text += node.data;
        }
        return [text, nodes];
    }
    // search backward for an opening delimiter, then forward for the one closing it
    function _selectPair(t, inner) {
        selection.collapseToStart();
        if (!selection.focusNode) {
            return;
        }
        var root = _blockAncestorOf(selection.focusNode);
        var [text, nodes] = _flattenText(root);
        // measure the cursor as a flat index, as focusNode may be an element
        var range = document.createRange();
        range.setStart(root, 0);
        range.setEnd(selection.focusNode, selection.focusOffset);
        var part = _pairedPartAt(t, text, range.toString().length);
        if (!part) {
            return;
        }
        var pos = function (index) {
            for (var i = nodes.length - 1; i >= 0; i--) {
                if (index >= nodes[i][1]) return [nodes[i][0], index - nodes[i][1]];
            }
        };
        // inner selects between the delimiters (vim's i"), otherwise they're included (a")
        var s = pos(inner ? part[0] + 1 : part[0]), e = pos(inner ? part[1] : part[1] + 1);
        if (s && e) {
            selection.setBaseAndExtent(s[0], s[1], e[0], e[1]);
        }
    }
    // a unit is either a native unit name accepted by Selection.modify, or a
    // function that expands the collapsed selection over the unit by itself.
    var _units = {
        w: "word",
        l: "lineboundary",
        s: "sentence",
        p: "paragraphboundary",
        q: (inner) => _selectPair(_quotes, inner),
        b: (inner) => _selectPair(_brackets, inner)
    };
    // `inner` excludes the unit's delimiters, and only function units can honour it,
    // as Selection.modify defines exactly one extent per granularity.
    function _selectUnit(w, inner) {
        var unit = _units[w];
        if (typeof unit === "function") {
            unit(inner);
        } else if (unit && (getBrowserName() !== "Firefox" || (w !== "p" && w !== "s"))) {
            // sentence and paragraphboundary not support in firefox
            // document.getSelection().modify("move", "backward", "paragraphboundary")
            // gets 0x80004001 (NS_ERROR_NOT_IMPLEMENTED)
            selection.collapseToStart();
            const lastPos = [selection.focusNode, selection.focusOffset];
            if (lastPos[1] === 0) {
                // if at start of a text node, just move one unit forward
                selection.modify("extend", "forward", unit);
                return;
            }
            selection.modify("extend", "backward", unit);
            _swapAnchors();
            selection.modify("extend", "forward", unit);
            if (lastPos[0] === selection.focusNode && lastPos[1] >= selection.focusOffset) {
                // the original position is supposed to be within the unit selected
                // if it's not, it's probably because the original position was at the start of the current unit
                // so restore it and extend forward
                selection.collapse(lastPos[0], lastPos[1]);
                selection.modify("extend", "forward", unit);
            }
        }
    }
    var _yankFunctions = [{}, {
        annotation: "Yank a word(w)/ line(l)/ sentence(s)/ paragraph(p)/ quote(q)/ bracket(b)",
        feature_group: 9,
        code: function(w) {
            var pos = [selection.focusNode, selection.focusOffset];
            self.hideCursor();
            _selectUnit(w);
            clipboard.write(selection.toString());
            selection.collapseToStart();
            selection.setPosition(pos[0], pos[1]);
            self.showCursor();
        }
    }, {
        annotation: "Copy selected text",
        feature_group: 9,
        code: function() {
            var pos = [selection.focusNode, selection.focusOffset];
            clipboard.write(selection.toString());
            if (runtime.conf.modeAfterYank === "Caret") {
                selection.setPosition(pos[0], pos[1]);
                self.showCursor();
                state = 1;
                _onStateChange();
            } else if (runtime.conf.modeAfterYank === "Normal") {
                state = 2;
                self.toggle();
            }
        }
    }];
    self.mappings.add("*", {
        annotation: "Search word under the cursor",
        feature_group: 9,
        code: function() {
            self.star();
        }
    });
    function clickLink(element, shiftKey) {
        flashPressedLink(element, () => {
            dispatchMouseEvent(element, ['click'], {shiftKey});
        });
    }
    self.mappings.add(KeyboardUtils.encodeKeystroke("<Enter>"), {
        annotation: "Click on node under cursor.",
        feature_group: 9,
        code: function() {
            clickLink(selection.focusNode.parentNode, false);
        }
    });
    self.mappings.add(KeyboardUtils.encodeKeystroke("<Shift-Enter>"), {
        annotation: "Click on node under cursor.",
        feature_group: 9,
        code: function() {
            clickLink(selection.focusNode.parentNode, true);
        }
    });
    self.mappings.add("zt", {
        annotation: "make cursor at top of window.",
        feature_group: 9,
        code: function() {
            var offset = cursor.getBoundingClientRect().top;
            self.hideCursor();
            document.scrollingElement.scrollTop += offset;
            self.showCursor();
        }
    });
    self.mappings.add("zz", {
        annotation: "make cursor at center of window.",
        feature_group: 9,
        code: function() {
            var offset = cursor.getBoundingClientRect().top - window.innerHeight/2;
            self.hideCursor();
            document.scrollingElement.scrollTop += offset;
            self.showCursor();
        }
    });
    self.mappings.add("zb", {
        annotation: "make cursor at bottom of window.",
        feature_group: 9,
        code: function() {
            var offset = window.innerHeight - cursor.getBoundingClientRect().bottom;
            self.hideCursor();
            document.scrollingElement.scrollTop -= offset;
            self.showCursor();
        }
    });
    self.mappings.add("f", {
        annotation: "Forward to next char.",
        feature_group: 9,
        code: function() {
            self.statusLine = self.name + " - " + status[state] + " - forward";
            Mode.showStatus();
            visualf = 1;
        }
    });
    self.mappings.add("F", {
        annotation: "Backward to next char.",
        feature_group: 9,
        code: function() {
            self.statusLine = self.name + " - " + status[state] + " - backward";
            Mode.showStatus();
            visualf = -1;
        }
    });
    self.mappings.add(";", {
        annotation: "Repeat latest f, F",
        feature_group: 9,
        code: function() {
            if (lastF) {
                visualSeek(lastF[0], lastF[1]);
            }
        }
    });
    self.mappings.add(",", {
        annotation: "Repeat latest f, F in opposite direction",
        feature_group: 9,
        code: function() {
            if (lastF) {
                visualSeek(-lastF[0], lastF[1]);
            }
        }
    });

    self.mappings.add("p", {
        annotation: "Expand selection to parent element",
        feature_group: 9,
        code: function() {
            var p = selection.focusNode;
            while (p !== document.body) {
                p = p.parentElement;
                var textNodes = getTextNodes(p, /./);
                var lastNode = textNodes[textNodes.length-1];
                var range = selection.getRangeAt(0);
                if (range.comparePoint(textNodes[0], 0) === -1
                    || range.comparePoint(lastNode, lastNode.length) === 1) {
                    self.hideCursor();
                    state = 2;
                    _onStateChange();
                    selection.setBaseAndExtent(textNodes[0], 0, lastNode, lastNode.length);
                    self.showCursor();
                    break;
                }
            }
        }
    });

    self.mappings.add("a", {
        annotation: "Select a word(w)/ line(l)/ sentence(s)/ paragraph(p)/ quote(q)/ bracket(b)",
        feature_group: 9,
        code: function(w) {
            self.hideCursor();
            state = 2;
            _onStateChange();
            _selectUnit(w);
            self.showCursor();
        }
    });

    self.mappings.add("i", {
        annotation: "Select inner quote(q)/ bracket(b), i.e. without the delimiters",
        feature_group: 9,
        code: function(w) {
            self.hideCursor();
            state = 2;
            _onStateChange();
            _selectUnit(w, true);
            self.showCursor();
        }
    });

    self.mappings.add("V", {
        annotation: "Select entire lines",
        feature_group: 9,
        code: function() {
            self.hideCursor();
            state = 2;
            _onStateChange();
            switch (selection.type) {
                case "Caret":
                    _selectUnit("l");
                    break;
                case "Range":
                    const direction = selection.direction;
                    _swapAnchors();
                    selection.modify("extend", direction === "forward" ? "backward" : "forward", "lineboundary");
                    _swapAnchors();
                    selection.modify("extend", direction, "lineboundary");
                    break;
                default:
                    return;
            }
            self.showCursor();
        }
    });

    var selection = document.getSelection(),
        matches = [],
        currentOccurrence = 0,
        state = 0,
        status = ['', 'Caret', 'Range'],
        mark_template = document.createElement("div"),
        cursor = document.createElement("div");
    cursor.className = "surfingkeys_cursor";
    cursor.style.zIndex = 2147483299;

    // f in visual mode
    var visualf = 0, lastF = null;

    // the character that a key stands for when seeking, or "" for keys that
    // stand for no character at all, such as <Esc> or the arrow keys.
    function seekChar(keyName) {
        if (KeyboardUtils.isPrintable(keyName)) {
            return keyName;
        }
        return KeyboardUtils.decodeKeystroke(keyName) === "<Space>" ? " " : "";
    }

    // chars that window.find will not fold onto their CJK counterpart, so that
    // a seek has to look for each variant on its own.
    var seekVariants = {
        ".": ".。",
    };

    function findNearestTextNodeBy(chars, caseSensitive, backwards) {
        if (chars.length === 1) {
            return findNextTextNodeBy(chars, caseSensitive, backwards);
        }
        var start = [selection.anchorNode, selection.anchorOffset,
            selection.focusNode, selection.focusOffset];
        var nearest = null, nearestRange = null;
        for (var i = 0; i < chars.length; i++) {
            if (findNextTextNodeBy(chars[i], caseSensitive, backwards)) {
                var range = selection.getRangeAt(0);
                var cmp = nearestRange && range.compareBoundaryPoints(Range.START_TO_START, nearestRange);
                if (!nearestRange || (backwards ? cmp > 0 : cmp < 0)) {
                    nearestRange = range.cloneRange();
                    nearest = chars[i];
                }
            }
            if (start[0]) {
                selection.setBaseAndExtent(...start);
            }
        }
        // search the winner again, so that the selection is left exactly as a
        // plain search would have left it.
        return nearest !== null && findNextTextNodeBy(nearest, caseSensitive, backwards);
    }

    function visualSeek(dir, chr) {
        self.hideCursor();
        var lastPosBeforeF = [selection.anchorNode, selection.anchorOffset];
        var focusText = selection.focusNode && selection.focusNode.textContent;
        if (dir === 1 && focusText && selection.focusOffset < focusText.length) {
            // skip the char under cursor, which a match folded onto it would
            // otherwise keep finding in place.
            selection.setPosition(selection.focusNode, selection.focusOffset + 1);
        }
        // only a char that has case needs a case sensitive search, and staying
        // insensitive for the others is what lets , find ， and ( find （.
        var caseSensitive = chr.toLowerCase() !== chr.toUpperCase();
        if (findNearestTextNodeBy(seekVariants[chr] || chr, caseSensitive, (dir === -1))) {
            if (state === 1) {
                selection.setPosition(selection.focusNode, selection.focusOffset - 1);
            } else {
                var found = [selection.focusNode, selection.focusOffset - 1];
                selection.collapseToStart();
                selection.setPosition(lastPosBeforeF[0], lastPosBeforeF[1]);
                selection.extend(found[0], found[1]);
            }
        } else {
            selection.setPosition(lastPosBeforeF[0], lastPosBeforeF[1]);
        }
        self.showCursor();
    }

    function getTextNodeByY(y) {
        var node = null;
        var treeWalker = getTextNodes(document.body, /./, 0);
        while (treeWalker.nextNode()) {
            var br = treeWalker.currentNode.parentNode.getBoundingClientRect();
            if (br.top > window.innerHeight * y) {
                node = treeWalker.currentNode;
                break;
            }
        }
        return node;
    }

    self.hideCursor = function () {
        if (document.body.contains(cursor)) {
            cursor.remove();
            dispatchSKEvent("front", ['hideBubble']);
        }
    };

    self.showCursor = function () {
        if (selection.focusNode && (selection.focusNode.offsetHeight > 0 || selection.focusNode.parentNode.offsetHeight > 0)) {
            // https://developer.mozilla.org/en-US/docs/Web/API/Selection
            // If focusNode is a text node, this is the number of characters within focusNode preceding the focus. If focusNode is an element, this is the number of child nodes of the focusNode preceding the focus.
            let r = locateFocusNode(selection)
            if (r) {
                cursor.style.position = "fixed";
                cursor.style.left = r.left + 'px';
                cursor.style.top = r.top + 'px';
                cursor.style.height = r.height + 'px';
            }

            document.body.appendChild(cursor);
        }
    };
    self.getCursorPixelPos = function () {
        return cursor.getBoundingClientRect();
    };

    function select(found) {
        self.hideCursor();
        if (selection.anchorNode && state === 2) {
            selection.extend(found[0], found[1]);
        } else {
            selection.setPosition(found[0], found[1]);
        }
        self.showCursor();
    }

    function modifyByWORD(alter, sel) {
        var direction = sel[0];
        var backwards = direction === "backward";
        var endOf = sel[1] === "endofWORD";

        if (backwards) {
            // B: backward WORD
            var lastPos;
            var onWhiteSpace = /\s/.test(selection.focusNode.textContent.charAt(selection.focusOffset - 1));
            if (onWhiteSpace) {
                // if on whitespace, skip all whitespace backwards
                do {
                    lastPos = [selection.focusNode, selection.focusOffset];
                    selection.modify(alter, "backward", "character");
                    if (!selection.focusNode || !selection.focusNode.textContent || selection.focusOffset === 0) {
                        break;
                    }
                } while (/\s/.test(selection.focusNode.textContent.charAt(selection.focusOffset - 1)));
            }
            // skip non-whitespace backwards
            do {
                lastPos = [selection.focusNode, selection.focusOffset];
                selection.modify(alter, "backward", "character");
                if (!selection.focusNode || !selection.focusNode.textContent || selection.focusOffset === 0) {
                    break;
                }
            } while (selection.focusNode.textContent.charAt(selection.focusOffset - 1).trim().length > 0);
        } else {
            // W or E
            if (endOf) {
                // prevent E from stucking
                selection.modify(alter, "forward", "character");
            }
            var lastPos;
            var onWhiteSpace = /\s/.test(selection.focusNode.textContent.charAt(selection.focusOffset));
            if (!onWhiteSpace) {
                // if on non-whitespace, skip all non-whitespace forwards
                do {
                    lastPos = [selection.focusNode, selection.focusOffset];
                    selection.modify(alter, "forward", "character");
                    if (!selection.focusNode || !selection.focusNode.textContent || selection.focusOffset >= selection.focusNode.textContent.length) {
                        break;
                    }
                } while (selection.focusNode.textContent.charAt(selection.focusOffset).trim().length > 0);
            }

            if (!endOf) {
                // W: skip all whitespace forwards
                do {
                    lastPos = [selection.focusNode, selection.focusOffset];
                    selection.modify(alter, "forward", "character");
                    if (!selection.focusNode || !selection.focusNode.textContent || selection.focusOffset >= selection.focusNode.textContent.length) {
                        break;
                    }
                } while (/\s/.test(selection.focusNode.textContent.charAt(selection.focusOffset)));
            }
        }
    }

    function modifySelection() {
        var sel = self.map_node.meta.annotation.split(" ");
        var alter = (state === 2) ? "extend" : "move";
        self.hideCursor();

        if (sel[1] && sel[1].endsWith("WORD")) {
            modifyByWORD(alter, sel);
        } else {
            var granularity = sel[1];
            if (granularity === "endofword") {
                granularity = "word";
            }
            var prevPos = [selection.focusNode, selection.focusOffset];
            selection.modify(alter, sel[0], granularity);

            if (prevPos[0] === selection.focusNode && prevPos[1] === selection.focusOffset) {
                selection.modify(alter, sel[0], "word");
            }
            if (sel[0] === "forward" && sel[1] === "word") { // 'w'
                if (selection.focusNode && selection.focusNode.textContent && selection.focusOffset >= selection.focusNode.textContent.length) {
                    // if it's at the end of a line, move one word forward
                    selection.modify(alter, "forward", "word");
                } else {
                    // otherwise, skip whitespaces to find start of next word
                    while (selection.focusNode && selection.focusNode.textContent && /\s/.test(selection.focusNode.textContent.charAt(selection.focusOffset))) {
                        if (selection.focusOffset >= selection.focusNode.textContent.length) { break; }
                        selection.modify(alter, "forward", "character");
                    }
                }
            }
        }
        self.showCursor();
    }

    const markHolder_ = document.createElement("div");
    function createMark(className, node1, offset1, node2, offset2) {
        let rects = getTextRect(node1, offset1, node2, offset2);
        if (rects.length > 100) {
            // avoid hangs due to huge amounts of selection
            return []
        }
        const marks = Array.from(rects).map((r) => {
            if (r.width > 0 && r.height > 0) {
                var mark = mark_template.cloneNode(false);
                mark.className = className;
                mark.style.position = "absolute";
                mark.style.zIndex = 2147483299;
                mark.style.left = document.scrollingElement.scrollLeft + r.left + 'px';
                mark.style.top = document.scrollingElement.scrollTop + r.top + 'px';
                mark.style.width = r.width + 'px';
                mark.style.height = r.height + 'px';
                markHolder_.appendChild(mark);
                return mark;
            }
            return null;
        }).filter((m) => m !== null);
        if (marks.length && !document.documentElement.contains(markHolder_)) {
            document.documentElement.prepend(markHolder_);
        }
        return marks;
    }
    function createSelectionMark(node1, offset1, node2, offset2) {
        return createMark("surfingkeys_selection_mark", node1, offset1, node2, offset2)
    }
    function createMatchMark(node1, offset1, node2, offset2) {
        const marks = createMark("surfingkeys_match_mark", node1, offset1, node2, offset2);

        if (marks.length) {
            matches.push([node1, offset1, marks]);
        }
    }

    /**
     * A query without diacritics matches text with them (`a` finds `ä`), the way
     * the browser's own find does; a query that has any matches them exactly, so
     * typing the accent is how the user narrows the search.
     */
    function highlight(pattern) {
        const gpattern = new RegExp(pattern.source, "g" + pattern.flags);
        const fold = !hasDiacritics(pattern.source);
        const filter = fold ? {
            lastIndex: 0,
            test: (text) => pattern.test(foldDiacritics(text).text)
        } : pattern;
        getTextNodes(document.body, filter).forEach(function(node) {
            // match against the folded text, then map each match back to offsets
            // in the node, since folding can change where characters sit
            const { text, starts } = fold ? foldDiacritics(node.data) : { text: node.data };
            var mtches;
            gpattern.lastIndex = 0;
            while ((mtches = gpattern.exec(text)) !== null) {
                var match = mtches[0];
                if (match.length) {
                    var pos = gpattern.lastIndex - match.length;
                    var end = gpattern.lastIndex;
                    if (starts) {
                        // a match boundary inside one letter's expansion (half
                        // of `ss` from `ß`) covers no whole letter of the page
                        if (splitsLetter(starts, pos) || splitsLetter(starts, end)) {
                            continue;
                        }
                        pos = starts[pos];
                        end = starts[end];
                    }
                    createMatchMark(node, pos, node, end);
                } else {
                    // matches like \b
                    break;
                }
            }
        });
        if (matches.length) {
            currentOccurrence = 0;
            for (var i = 0; i < matches.length; i++) {
                var br = matches[i][2][0].getBoundingClientRect();
                if (br.top > 0) {
                    currentOccurrence = i;
                    break;
                }
            }
            dispatchSKEvent("front", ['showStatus', [undefined, undefined, currentOccurrence + 1 + ' / ' + matches.length]]);
        }
    }

    self.visualClear = function() {
        clearSelectionMark();
        self.hideCursor();
        matches = [];
        setSanitizedContent(markHolder_, "");
        markHolder_.remove();
        dispatchSKEvent("front", ['showStatus', [undefined, undefined, ""]]);
    };

    self.emptySelection = function() {
        document.getSelection().empty();
    };

    self.onEnter = function() {
        _incState();
    };

    self.onExit = function() {
        self.visualClear();
    };

    function _onStateChange() {
        self.mappings.add("y", _yankFunctions[state]);
        self.statusLine = self.name + " - " + status[state];
        Mode.showStatus();
    }
    function _incState() {
        state = (state + 1) % 3;
        _onStateChange();
    }

    self.restore = function() {
        if (selection && selection.anchorNode) {
            if (selection.type === "Range") { // use existing selection
                _incState();
            } else {
                selection.setPosition(selection.anchorNode, selection.anchorOffset);
            }
            self.showCursor();
            self.enter();
        }
    };
    self.toggle = function(ex) {
        switch (state) {
            case 1:
                selection.extend(selection.anchorNode, selection.anchorOffset);
                _incState();
                break;
            case 2:
                self.hideCursor();
                selection.collapse(selection.focusNode, selection.focusOffset);
                self.exit();
                _incState();
                break;
            default:
                if (selection && selection.type === "Range") { // if selection exists, restore it
                    self.restore();
                } else {
                    hints.create(runtime.conf.textAnchorPat, function (element, shiftKey) {
                        setTimeout(function () {
                            selection.setPosition(element[0], element[1]);
                            self.enter();
                            if (ex === "z" || shiftKey) {
                                if (element[1] === 0) {
                                    selection.extend(element[0], element[0].textContent.length);
                                } else {
                                    selection.extend(element[0], element[1] + element[2].length);
                                }
                                _incState();
                            }
                            self.showCursor();
                        }, 0);
                    });
                }
                break;
        }
    };

    self.star = function() {
        let query;
        if (selection.type === "Range") {
            query = selection.toString();
        } else if (selection.focusNode && selection.focusNode.nodeValue) {
            query = getWordUnderCursor();
        }
        if (query.length && query !== ".") {
            self.hideCursor();
            var pos = [selection.focusNode, selection.focusOffset];
            RUNTIME('updateInputHistory', { find: query });
            self.visualClear();
            highlight(new RegExp(query, runtime.getCaseSensitive(query) ? "" : "i"));
            if (state === 2) { // go back to caret mode
                state = 1;
                _onStateChange();
            }
            selection.setPosition(pos[0], pos[1]);
            self.showCursor();
        }
    };

    self.next = function(backward) {
        if (matches.length) {
            // need enter visual mode again when modeAfterYank is set to Normal / Caret.
            if (state === 0) {
                self.enter();
            }
            currentOccurrence = (backward ? (matches.length + currentOccurrence - 1) : (currentOccurrence + 1)) % matches.length;
            select(matches[currentOccurrence]);
            dispatchSKEvent("front", ['showStatus', [undefined, undefined, currentOccurrence + 1 + ' / ' + matches.length]]);
        } else if (runtime.conf.lastQuery) {
            highlight(new RegExp(runtime.conf.lastQuery, runtime.getCaseSensitive(runtime.conf.lastQuery) ? "" : "i"));
            self.visualEnter(runtime.conf.lastQuery);
        }
    };

    self.feedkeys = function(keys) {
        setTimeout(function() {
            var evt = new Event("keydown");
            for (var i = 0; i < keys.length; i ++) {
                evt.sk_keyName = keys[i];
                Mode.handleMapKey.call(self, evt);
            }
        }, 1);
    };

    function findNextTextNodeBy(query, caseSensitive, backwards) {
        var found = false;
        // window.find sometimes does not move selection forward
        var firstNode = null;
        while (window.find(query, caseSensitive, backwards)) {
            if (selection.anchorNode.splitText) {
                found = true;
                break;
            } else if (firstNode === null) {
                firstNode = selection.anchorNode;
            } else if (firstNode === selection.anchorNode) {
                break;
            }
        }
        return found;
    }
    self.visualUpdate = function(query) {
        self.visualClear();

        // set caret to top in view
        selection.setPosition(getTextNodeByY(0), 0);

        var scrollTop = document.scrollingElement.scrollTop,
            posToStartFind = [selection.anchorNode, selection.anchorOffset];

        var caseSensitive = runtime.getCaseSensitive(query);
        if (findNextTextNodeBy(query, caseSensitive, false)) {
            selection.setPosition(posToStartFind[0], posToStartFind[1]);
        } else {
            // start from beginning if no found from current position
            selection.setPosition(document.body.firstChild, 0);
        }

        if (findNextTextNodeBy(query, caseSensitive, false)) {
            if (document.scrollingElement.scrollTop !== scrollTop) {
                // set new start position if there is no occurrence in current view.
                scrollTop = document.scrollingElement.scrollTop;
                posToStartFind = [selection.anchorNode, selection.anchorOffset];
            }
            createMatchMark(selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset);

            while (document.scrollingElement.scrollTop === scrollTop && findNextTextNodeBy(query, caseSensitive, false)) {
                createMatchMark(selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset);
            }
            document.scrollingElement.scrollTop = scrollTop;
            selection.setPosition(posToStartFind[0], posToStartFind[1]);
        }

    };

    self.visualEnter = function (query) {
        if (query.length === 0 || query === ".") {
            return;
        }
        self.visualClear();
        highlight(new RegExp(query, runtime.getCaseSensitive(query) ? "" : "i"));
        if (matches.length) {
            self.enter();
            select(matches[currentOccurrence]);
        } else {
            dispatchSKEvent("front", ['showStatus', [undefined, undefined, "Pattern not found: {0}".format(query)], 1000]);
        }
    };

    /**
     * Mark every occurrence of a LITERAL string and bring the first one into view,
     * without entering visual mode and without moving the selection.
     *
     * `visualEnter` is the same highlight followed by a mode change and a selection
     * on the match, which is what a user pressing Enter on `/` asked for. A caller
     * that is only pointing the user at something did not: the LLM chat highlights
     * where on the page its answer came from while the omnibar still holds the
     * focus, and entering visual mode under it would leave the two fighting over
     * every keystroke.
     *
     * The query is escaped rather than compiled, because it comes from a model or
     * from page text rather than from someone typing a pattern: an unbalanced
     * bracket in it would otherwise throw instead of matching nothing.
     *
     * @param {string} query the text to look for.
     * @returns {number} how many occurrences were marked.
     */
    self.highlightMatches = function (query) {
        self.visualClear();
        if (!query) {
            return 0;
        }
        const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        highlight(new RegExp(escaped, runtime.getCaseSensitive(query) ? "" : "i"));
        if (matches.length) {
            // `highlight` already picked the first occurrence at or below the top of
            // the viewport, so this scrolls only when there is none in view
            scrollIntoViewIfNeeded(matches[currentOccurrence][2][0], true);
        }
        return matches.length;
    };

    self.findSentenceOf = function (query) {
        var wr = new RegExp("\\b" + query + "\\b");
        var elements = getVisibleElements(function(e, v) {
            if (wr.test(e.innerText)) {
                v.push(e);
            }
        });
        elements = filterAncestors(elements);

        var sentence = "";
        actionWithSelectionPreserved(function(selection) {
            selection.setPosition(elements[0], 0);
            if (window.find(query, false, false, true, true)) {
                _selectUnit("s");
                sentence = selection.toString();
            }
        });
        return sentence;
    };

    var _style = {};
    /**
     * Set styles for visual mode.
     *
     * @param {string} element element in visual mode, which can be `marks` and `cursor`.
     * @param {string} style css style
     * @name Visual.style
     *
     * @example
     * Visual.style('marks', 'background-color: #89a1e2;');
     * Visual.style('cursor', 'background-color: #9065b7;');
     */
    self.style = function (element, style) {
        _style[element] = style;

        cursor.setAttribute('style', _style.cursor || '');
        mark_template.setAttribute('style', _style.marks || '');
    };
    return self;
}

export default createVisual;
