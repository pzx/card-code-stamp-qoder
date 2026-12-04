/* Recolor mode: 源文件已带码条结构时，只改现有码条颜色（不再新画矩形，避免对象重复与相邻条细缝）。
   Placeholders: NEW_W NEW_H TRIM_W TRIM_H LEFTS WIDTHS BITOF TOP_OFF BAR_H NBARS CODES */
(function () {
    var doc = app.activeDocument;
    var NEW_W = {{NEW_W}}, NEW_H = {{NEW_H}};
    var TRIM_W = {{TRIM_W}}, TRIM_H = {{TRIM_H}};
    var lefts = [{{LEFTS}}], widths = [{{WIDTHS}}], bitOf = [{{BITOF}}];
    var topOff = {{TOP_OFF}}, barH = {{BAR_H}}, nBars = {{NBARS}};
    var codes = [{{CODES}}];
    var report = [];
    var nAB = doc.artboards.length;
    var n = Math.min(nAB, codes.length);
    var TOL = 0.3 * 72 / 25.4;
    var SEAM = 0.02 * 72 / 25.4;          // 相邻黑条搭接量，消除导出取整造成的白缝

    var orig = [];
    for (var i = 0; i < nAB; i++) orig.push(doc.artboards[i].artboardRect);
    var ow = orig[0][2] - orig[0][0], oh = orig[0][1] - orig[0][3];

    function spansFull(b) { return (b[2] - b[0]) > ow * 0.9 && (b[1] - b[3]) > oh * 0.9; }
    function isTrimFrame(b) {
        return Math.abs((b[2] - b[0]) - TRIM_W) < 1.5 && Math.abs((b[1] - b[3]) - TRIM_H) < 1.5;
    }
    var toDelete = [];
    var cps = doc.compoundPathItems;
    for (var i = 0; i < cps.length; i++) {
        try {
            var cp = cps[i];
            if ((spansFull(cp.geometricBounds) || isTrimFrame(cp.geometricBounds)) && cp.pathItems.length > 0) {
                var ch = cp.pathItems[0];
                if (ch.stroked && !ch.filled && !ch.clipping) toDelete.push(cp);
            }
        } catch (e) {}
    }
    var ps = doc.pathItems;
    for (var i = 0; i < ps.length; i++) {
        try {
            var p = ps[i];
            if (p.stroked && !p.filled && !p.clipping && (spansFull(p.geometricBounds) || isTrimFrame(p.geometricBounds))) toDelete.push(p);
        } catch (e) {}
    }
    var deleted = 0;
    for (var i = 0; i < toDelete.length; i++) {
        try { toDelete[i].remove(); deleted++; } catch (e) {}
    }
    report.push("deletedMarks=" + deleted);

    for (var i = 0; i < n; i++) {
        var r = orig[i];
        var cx = (r[0] + r[2]) / 2, cy = (r[1] + r[3]) / 2;
        doc.artboards[i].artboardRect = [cx - NEW_W / 2, cy + NEW_H / 2, cx + NEW_W / 2, cy - NEW_H / 2];
    }

    var abLeft = [], abBottom = [];
    for (var i = 0; i < n; i++) {
        var rr = doc.artboards[i].artboardRect;
        abLeft.push(rr[0]); abBottom.push(rr[3]);
    }
    function pageOf(left, bottom) {
        for (var i = 0; i < n; i++) {
            if (Math.abs(abLeft[i] - left) < TOL && Math.abs(abBottom[i] - bottom) < TOL) return i;
        }
        return -1;
    }

    var barRef = {};
    var done = {};
    var recolored = 0, snapped = 0;
    var paths = doc.pathItems;
    var total = paths.length;
    for (var k = 0; k < total; k++) {
        try {
            var p = paths[k];
            if (!p.filled || p.clipping) continue;
            var b = p.geometricBounds;
            if (Math.abs((b[1] - b[3]) - barH) > TOL) continue;
            var w = b[2] - b[0];
            for (var s = 0; s < nBars; s++) {
                if (Math.abs(w - widths[s]) > TOL) continue;
                var pi = pageOf(b[0] - lefts[s], b[3]);
                if (pi < 0) continue;
                var bit = (codes[pi] >> bitOf[s]) & 1;
                var c = new CMYKColor();
                c.cyan = 0; c.magenta = 0; c.yellow = 0; c.black = bit ? 100 : 0;
                p.fillColor = c;
                p.stroked = false;
                try { p.overprint = false; } catch (eOv) {}
                try {
                    p.width = widths[s];
                    p.height = barH;
                    p.position = [abLeft[pi] + lefts[s], abBottom[pi] + barH];
                    snapped++;
                } catch (eSnap) {}
                barRef[pi + "_" + s] = p;
                done[pi + "_" + s] = true;
                recolored++;
                break;
            }
        } catch (e) {}
    }

    var drawn = 0;
    var missing = [];
    for (var i = 0; i < n; i++) {
        var r2 = doc.artboards[i].artboardRect;
        for (var s = 0; s < nBars; s++) {
            if (done[i + "_" + s]) continue;
            var bit2 = (codes[i] >> bitOf[s]) & 1;
            var rect = doc.pathItems.rectangle(r2[3] + topOff, r2[0] + lefts[s], widths[s], barH);
            rect.stroked = false;
            rect.filled = true;
            var c2 = new CMYKColor();
            c2.cyan = 0; c2.magenta = 0; c2.yellow = 0; c2.black = bit2 ? 100 : 0;
            rect.fillColor = c2;
            try { rect.overprint = false; } catch (eOv2) {}
            barRef[i + "_" + s] = rect;
            drawn++;
            if (missing.length < 8) missing.push((i + 1) + "." + (s + 1));
        }
    }

    // 相邻两条都是黑条时，让左边那条向右搭接一点（同色重叠不可见），消除 AI 放大时的白缝
    var seams = 0;
    for (var i = 0; i < n; i++) {
        for (var s = 0; s < nBars - 1; s++) {
            var a = barRef[i + "_" + s], b2 = barRef[i + "_" + (s + 1)];
            if (!a || !b2) continue;
            if (!((codes[i] >> bitOf[s]) & 1) || !((codes[i] >> bitOf[s + 1]) & 1)) continue;
            try {
                var ab = a.geometricBounds, bb = b2.geometricBounds;
                var left = ab[0], top = ab[1];
                a.width = (bb[0] - left) + SEAM;
                a.position = [left, top];
                seams++;
            } catch (eSeam) {}
        }
    }

    report.push("artboards=" + n);
    report.push("recolored=" + recolored);
    report.push("snapped=" + snapped);
    report.push("seamsClosed=" + seams);
    report.push("drawn=" + drawn);
    report.push("missing=" + missing.join(","));
    report.push("codes=" + codes.join(","));
    return report.join(";");
})();
