/* Recolor mode: 源文件已带码条结构时，只改现有码条颜色（不再新画矩形，避免对象重复与相邻条细缝）。
   匹配按「槽位可见矩形」：条的几何可以比槽位大（出血几何被未出血页面裁切），
   只要它落在画板内的可见部分等于槽位矩形就算命中，随后吸附到模版几何。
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
    var OVER = 4.0 * 72 / 25.4;          // 允许条比模版条高多出 4mm（出血几何被裁切）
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

    var abL = [], abT = [], abR = [], abB = [];
    for (var i = 0; i < n; i++) {
        var rr = doc.artboards[i].artboardRect;
        abL.push(rr[0]); abT.push(rr[1]); abR.push(rr[2]); abB.push(rr[3]);
    }

    // 候选：填充、未裁切、条高在 [barH-TOL, barH+OVER] 内的路径
    var cand = [], cl = [], ct = [], cr = [], cb = [];
    var paths = doc.pathItems;
    var total = paths.length;
    for (var k = 0; k < total; k++) {
        try {
            var q = paths[k];
            if (!q.filled || q.clipping) continue;
            var b = q.geometricBounds;
            var h = b[1] - b[3];
            if (h < barH - TOL || h > barH + OVER) continue;
            cand.push(q); cl.push(b[0]); ct.push(b[1]); cr.push(b[2]); cb.push(b[3]);
        } catch (e) {}
    }
    var cn = cand.length;
    var used = [];
    for (var c = 0; c < cn; c++) used.push(false);

    // 候选按画板分桶（一条出血条可能同时压到相邻画板，两边都放，靠槽位矩形判定）
    var buckets = [];
    for (var i = 0; i < n; i++) buckets.push([]);
    for (var c = 0; c < cn; c++) {
        for (var i = 0; i < n; i++) {
            if (cl[c] < abR[i] && cr[c] > abL[i] && cb[c] < abT[i] && ct[c] > abB[i]) buckets[i].push(c);
        }
    }

    var barRef = {};
    var done = {};
    var recolored = 0, snapped = 0;
    for (var i = 0; i < n; i++) {
        for (var s = 0; s < nBars; s++) {
            var L = abL[i] + lefts[s], B = abB[i], R2 = L + widths[s], T = B + barH;
            var hit = -1;
            var list = buckets[i];
            for (var m = 0; m < list.length; m++) {
                var c2 = list[m];
                if (used[c2]) continue;
                var vl = Math.max(cl[c2], abL[i]), vr = Math.min(cr[c2], abR[i]);
                var vb = Math.max(cb[c2], abB[i]), vt = Math.min(ct[c2], abT[i]);
                if (vr - vl <= 0 || vt - vb <= 0) continue;
                if (Math.abs(vl - L) > TOL || Math.abs(vr - R2) > TOL) continue;
                if (Math.abs(vb - B) > TOL || Math.abs(vt - T) > TOL) continue;
                hit = c2;
                break;
            }
            if (hit < 0) continue;
            used[hit] = true;
            var p2 = cand[hit];
            var bit = (codes[i] >> bitOf[s]) & 1;
            var col = new CMYKColor();
            col.cyan = 0; col.magenta = 0; col.yellow = 0; col.black = bit ? 100 : 0;
            p2.fillColor = col;
            p2.stroked = false;
            try { p2.overprint = false; } catch (eOv) {}
            try {
                p2.width = widths[s];
                p2.height = barH;
                p2.position = [L, T];
                snapped++;
            } catch (eSnap) {}
            barRef[i + "_" + s] = p2;
            done[i + "_" + s] = true;
            recolored++;
        }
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
            var c3 = new CMYKColor();
            c3.cyan = 0; c3.magenta = 0; c3.yellow = 0; c3.black = bit2 ? 100 : 0;
            rect.fillColor = c3;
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
    report.push("candidates=" + cn);
    report.push("recolored=" + recolored);
    report.push("snapped=" + snapped);
    report.push("seamsClosed=" + seams);
    report.push("drawn=" + drawn);
    report.push("missing=" + missing.join(","));
    report.push("codes=" + codes.join(","));
    return report.join(";");
})();
