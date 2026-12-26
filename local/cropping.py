"""Cut a page into lines by pen stroke instead of by rectangle.

Handwritten Khmer lines interlock: vowels and subscripts (ជើង) reach into the next line, and lines
slope. A plain rectangle therefore shows pieces of its neighbours and cuts off its own strokes.

  1. Find the ink (strokes that differ from the paper around them); ignore ruled lines.
  2. Find each line's core: a sloping band through its main consonants.
  3. Give every connected stroke to one line: the core it runs through, or, for loose vowels,
     signs and subscripts, the line that fits best by distance, height and ink colour.
     A mark that could be either line's stays in both, and so does the stretch between two lines
     of a stroke that joins them: a little extra ink does less harm than a missing vowel.
  4. Cut out the box, grown to hold the line's whole strokes, and paint other lines' ink over
     with the colour of the paper around it.
"""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image

WORK_EDGE = 2000    # ink is analysed at this size at most; crops keep the photo's resolution
CORE = 0.22         # half height of the core band, as a share of the line height
GROW = 0.55         # how far a crop may grow past its box, as a share of the line height
SPLIT_SHARE = 0.25  # a stroke is split only if a second line holds this share of its core ink
THROUGH = 0.7       # a stroke runs through a line if it crosses this share of its core
REACH = 0.6         # a loose mark belongs to a line only within this share of the line height
OUTSIDE = 0.35      # the same for a mark that lies wholly outside the line's box
DEEP, CLOSE = 0.23, 0.10   # a piece this near another line's centre and letters is that line's mark
TANGLED = 0.32, 0.11       # the same, a little looser, for strokes that meet at three points or more
GAP, COLOUR = 1.25, 0.5    # weight of distance to the letters and of ink colour against height
CLOSE_CALL = 0.15   # a loose mark whose two best lines score this close is kept in both crops
ERASED, RESTORED = 1, 2  # what the reviewer did to a pixel
FAINT = 0.5         # strokes fainter than this share of normal ink show through from the back


def find_strokes(rgb: np.ndarray, line_h: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Number every connected pen stroke (0 = paper).
    Returns the numbers, for each number whether it is a straight rule, and the ink's colour."""
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    small = cv2.resize(lab, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
    k = max(3, int(line_h * 0.3) | 1)
    paper = np.dstack([cv2.medianBlur(c, k) for c in cv2.split(small)])
    paper = cv2.resize(paper, (lab.shape[1], lab.shape[0]), interpolation=cv2.INTER_LINEAR)
    d = lab.astype(np.int16) - paper.astype(np.int16)
    darker = np.clip(-d[..., 0], 0, 255)
    diff = np.where(darker > 6, darker + np.hypot(d[..., 1], d[..., 2]), 0).clip(0, 255).astype(np.uint8)
    marked = diff[diff > 8]
    if not marked.size:
        return np.zeros(diff.shape, np.int32), np.zeros(1, bool), d[..., 1:]
    level, _ = cv2.threshold(marked.reshape(-1, 1), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    ink = (diff > max(14, level * 0.8)).astype(np.uint8)
    normal = float(np.median(diff[diff > max(14, level)])) if (diff > max(14, level)).any() else 14.0

    # Ruled lines and underlines are long, straight and thin. Numbered apart from the letters,
    # so that they do not tie a whole row of letters together.
    n = int(max(25, line_h * 1.6))
    rules = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((1, n), np.uint8)) \
        | cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((n, 1), np.uint8))
    ink[rules > 0] = 0
    count, labels = cv2.connectedComponents(ink, connectivity=8)
    more, rule_labels = cv2.connectedComponents(rules, connectivity=8)
    labels = np.where(rule_labels > 0, rule_labels + count - 1, labels)
    count += more - 1

    # drop specks, printed rules and writing that shows through from the back of the sheet
    flat, size = labels.ravel(), np.bincount(labels.ravel(), minlength=count)
    strength = np.bincount(flat, diff.ravel(), minlength=count) / np.maximum(size, 1)
    keep = (strength >= FAINT * normal) & (size >= max(4, (0.04 * line_h) ** 2))
    keep[0] = False
    new = np.zeros(count, np.int32)
    new[keep] = np.arange(1, keep.sum() + 1)
    is_rule = np.arange(count) > count - more
    return new[labels], np.concatenate([[False], is_rule[keep]]), d[..., 1:]


class LineCutter:
    def __init__(self, img: Image.Image, boxes: list[list[int]]):
        self.img = np.asarray(img.convert("RGB"))
        H, W = self.img.shape[:2]
        self.k = min(1.0, WORK_EDGE / max(H, W))
        small = self.img if self.k == 1 else cv2.resize(self.img, None, fx=self.k, fy=self.k, interpolation=cv2.INTER_AREA)
        self.boxes = boxes
        b = np.array(boxes, float).reshape(-1, 4) * self.k
        heights = b[:, 3] - b[:, 1]
        typical = float(np.median(heights)) if len(b) else 40.0
        self.h = np.minimum(heights, typical * 1.3)
        # the distance between lines; unlike a box, it does not grow with the slope
        apart = np.diff(np.sort((b[:, 1] + b[:, 3]) / 2))
        pitch = float(np.median(apart)) if len(apart) else typical
        self.pitch = float(np.clip(pitch, 0.5 * typical, typical))
        self.long = 5 * self.pitch  # a line this wide shows its slope
        self.strokes, self.is_rule, self.colour = find_strokes(small, typical)
        self.ink = self.strokes > 0
        self.shared = [[] for _ in boxes]  # per line: pixels owned by a neighbour that may be its own
        self.owner = self._assign(b)  # per pixel: line number, -1 = paper, -2 = ink of no line

    def _core(self, box, h, slope=None):
        """Slope and height of the band through the main consonants: y = a * x + c.

        Tries slopes and keeps the one that packs the ink into the sharpest row near the middle of
        the box, unless the slope is given."""
        H, W = self.ink.shape
        x1, y1, x2, y2 = (int(round(v)) for v in box)
        x1, x2, y1, y2 = max(x1, 0), min(x2, W), max(y1, 0), min(y2, H)
        mid, centre = (y1 + y2) / 2, (x1 + x2) / 2
        yy, xx = np.nonzero(self.ink[y1:y2, x1:x2]) if x2 > x1 and y2 > y1 else ((), ())
        if len(yy) < 20:
            return slope or 0.0, mid - (slope or 0.0) * centre
        step = len(yy) // 4000 + 1  # a few thousand points show the slope as well as all of them
        yy, xx = yy[::step] + y1 - mid, xx[::step] + x1 - centre
        limit = min(0.8 * (y2 - y1) / (x2 - x1), 0.25)
        slopes = np.linspace(-limit, limit, 41) if slope is None else [slope]
        rows = np.arange(-int(h), int(h) + 1)

        def ink_rows(a, tall):
            """Ink per row along slope a, counting the middle of the box and not the neighbours."""
            r = np.round(yy - a * xx).astype(int) + int(h)
            ink = np.bincount(r[(r >= 0) & (r < len(rows))], minlength=len(rows)).astype(np.float32)
            return cv2.GaussianBlur(ink[None], (0, 0), max(1.0, 0.08 * tall))[0] * np.exp(-((rows / (0.35 * tall)) ** 2))

        # the slope: judged at the distance between lines, because h still includes the slope at first
        a = float(max(slopes, key=lambda a: (ink_rows(a, min(h, self.pitch)) ** 2).sum()))
        ink = ink_rows(a, h)
        top = ink > 0.5 * ink.max()
        offset = float((rows[top] * ink[top]).sum() / max(ink[top].sum(), 1e-6))
        return a, mid + offset - a * centre

    def _cores(self, b):
        """The core of every line; also takes the slope out of the line heights."""
        # Slopes change little from one line to the next, so each line takes the middle value of its own
        # and its neighbours'. A line too short to show its slope relies on the neighbours alone.
        width, tall, mid = b[:, 2] - b[:, 0], b[:, 3] - b[:, 1], (b[:, 1] + b[:, 3]) / 2
        long = [i for i in np.argsort(mid, kind="stable") if width[i] >= self.long]
        found = {i: self._core(b[i], self.h[i])[0] for i in long}
        slope = np.zeros(len(b))
        for i in range(len(b)):
            above = [found[j] for j in long if mid[j] < mid[i] and j != i][-1:]
            below = [found[j] for j in long if mid[j] >= mid[i] and j != i][:1]
            own = [found[i]] if i in found else []
            if above + below + own:
                slope[i] = np.median(above + below + own)
        self.h = np.minimum(self.h, np.maximum(tall - np.abs(slope) * width, 0.5 * tall))
        return [self._core(box, h, float(a)) for box, h, a in zip(b, self.h, slope)]

    def _assign(self, b):
        H, W = self.ink.shape
        owner = np.where(self.ink, -2, -1).astype(np.int32)
        if not len(b):
            return owner
        n, labels = len(self.is_rule), self.strokes
        share = np.zeros((n, len(b)))
        bands = self._cores(b)
        for i, (box, h) in enumerate(zip(b, self.h)):
            a, c = bands[i]
            x1, x2 = max(int(box[0]), 0), min(int(np.ceil(box[2])), W)
            xx = np.arange(x1, x2)
            if x2 <= x1:
                continue
            top = max(int(min(a * x1, a * x2) + c - h), 0)
            bottom = min(int(max(a * x1, a * x2) + c + h) + 1, H)
            yy = np.arange(top, bottom)[:, None]
            band = np.abs(yy - (a * xx + c)) <= CORE * h
            share[:, i] = np.bincount(labels[top:bottom, x1:x2][band], minlength=n)
        share[0] = 0
        share[self.is_rule] = 0
        best, total = share.argmax(1), share.max(1)
        comp = np.full(n, -2, np.int32)
        comp[total > 0] = best[total > 0]
        comp[0] = -1
        owner = comp[labels]

        # a stroke that runs through two cores joins two lines: split it between them
        for c in np.flatnonzero((share >= SPLIT_SHARE * np.maximum(share.max(1, keepdims=True), 1)).sum(1) > 1):
            lines = np.flatnonzero(share[c] >= SPLIT_SHARE * share[c].max())
            mids = np.array([(b[i][1] + b[i][3]) / 2 for i in lines])
            if np.ptp(mids) < 0.4 * self.h[lines].min():
                continue  # boxes on the same row: the larger share keeps the stroke
            yy, xx = np.nonzero(labels == c)
            dist = np.stack([np.abs(yy - (bands[i][0] * xx + bands[i][1])) / self.h[i] for i in lines])
            owner[yy, xx] = lines[dist.argmin(0)]

        self._assign_loose(owner, comp, b, bands)
        self._return_marks(owner, b, bands)
        self._keep_joined_strokes(share, b, bands)
        return owner

    def _keep_joined_strokes(self, share, b, bands):
        """Where strokes of two lines touch, nothing shows where one ends: a long ្រ may run right down
        to the next line's letters. Each line keeps the joined stroke up to the other line's core."""
        mid = (b[:, 1] + b[:, 3]) / 2
        for c in np.flatnonzero((share > 0).sum(1) > 1):
            yy, xx = np.nonzero(self.strokes == c)
            lines, off = np.flatnonzero(share[c]), {}
            for i in lines:
                off[i] = (yy - (bands[i][0] * xx + bands[i][1])) / self.h[i]
            # only lines the stroke really runs through, not ones it just pokes into
            through = [i for i in lines if np.ptp(off[i][np.abs(off[i]) <= CORE]) >= THROUGH * 2 * CORE]
            y0, x0 = yy.min(), xx.min()
            for i in through:
                others = [j for j in through if abs(mid[i] - mid[j]) >= 0.4 * min(self.h[i], self.h[j])]
                if not others:
                    continue
                free = np.all([np.abs(off[j]) > CORE for j in others], axis=0)
                part = np.zeros((np.ptp(yy) + 1, np.ptp(xx) + 1), np.uint8)
                part[yy[free] - y0, xx[free] - x0] = 1
                pieces = cv2.connectedComponents(part, connectivity=8)[1][yy - y0, xx - x0]
                own = np.unique(pieces[free & (np.abs(off[i]) <= CORE)])
                keep = free & np.isin(pieces, own)
                self.shared[i].append((yy[keep], xx[keep]))

    def _assign_loose(self, owner, comp, b, bands):
        """Loose vowels, signs and subscripts. Distance alone is not enough: a long ុ ends close to
        the next line. Its height between the lines and the colour of the pen help to decide."""
        H, W = owner.shape
        labels, letters = self.strokes, owner.copy()  # compare with letters, not with other marks
        order = np.argsort(labels, axis=None, kind="stable")
        ends = np.cumsum(np.bincount(labels.ravel(), minlength=len(comp)))
        for c in np.flatnonzero(comp == -2):
            yy, xx = np.unravel_index(order[ends[c - 1]:ends[c]], labels.shape)
            cy, cx = yy.mean(), xx.mean()
            tall, wide = np.ptp(yy) + 1, np.ptp(xx) + 1
            inside = np.array([((yy >= y1) & (yy < y2) & (xx >= x1) & (xx < x2)).mean() for x1, y1, x2, y2 in b])
            if self.is_rule[c] or (wide > 5 * tall and wide > 0.5 * self.h.min()):
                # an underline or table line: the line whose box holds it, else the line above it
                line = int(np.argmax(inside))
                if inside[line] <= 0.6:
                    drop = np.array([cy - (a * cx + o) if x1 <= cx <= x2 else np.inf
                                     for (a, o), (x1, _, x2, _) in zip(bands, b)])
                    drop[drop <= 0] = np.inf
                    line = int(np.argmin(drop))
                    if drop[line] > 0.75 * self.h[line] or wide > 1.05 * (b[line][2] - b[line][0]):
                        continue
                owner[yy, xx] = line
                continue
            m = int(REACH * self.h.max()) + 1
            y0, x0 = max(yy.min() - m, 0), max(xx.min() - m, 0)
            view = np.s_[y0:min(yy.max() + m, H), x0:min(xx.max() + m, W)]
            around, colour = letters[view], self.colour[view]
            own_colour = self.colour[yy, xx].mean(0)
            costs = []
            for i in np.unique(around[around >= 0]):
                ink = around == i
                h = self.h[i]
                gap = cv2.distanceTransform((~ink).astype(np.uint8), cv2.DIST_L2, 3)[yy - y0, xx - x0].min() / h
                if gap > REACH:
                    continue
                if inside[i] == 0 and (gap > OUTSIDE or max(tall, wide) < 0.12 * h or not b[i][0] <= cx <= b[i][2]):
                    continue  # a speck, a punched hole or a margin line, not a vowel
                height = abs(cy - (bands[i][0] * cx + bands[i][1])) / h
                other = min(np.hypot(*(colour[ink].mean(0) - own_colour)) / 30, 1)
                costs.append((GAP * gap + height + COLOUR * other, int(i)))
            costs.sort()
            owner[yy, xx] = costs[0][1] if costs else -2
            if len(costs) > 1 and costs[1][0] - costs[0][0] < CLOSE_CALL:
                self.shared[costs[1][1]].append((yy, xx))

    def _return_marks(self, owner, b, bands):
        """A vowel or subscript that touches the neighbouring line was given to it as one stroke.
        Give it back if it sits deep in its real line, almost touching the letters there. The loop
        of a letter such as ៀ also reaches that far, but it hangs on its own line at exactly two
        points, so such a piece stays and is also shown in the other line, like other close calls."""
        H, W = owner.shape
        before = owner.copy()
        mid = (b[:, 1] + b[:, 3]) / 2
        for i, h in enumerate(self.h):
            iy, ix = np.nonzero(before == i)
            height_i = np.abs(iy - (bands[i][0] * ix + bands[i][1])) / h
            for j in range(len(b)):
                if i == j or abs(mid[i] - mid[j]) > 2 * h or abs(mid[i] - mid[j]) < 0.4 * h:
                    continue
                x1, x2 = int(max(b[i][0], b[j][0], 0)), int(min(b[i][2], b[j][2], W))
                y1, y2 = int(max(min(b[i][1], b[j][1]) - h, 0)), int(min(max(b[i][3], b[j][3]) + h, H))
                if x2 <= x1:
                    continue
                height_j = np.abs(iy - (bands[j][0] * ix + bands[j][1])) / self.h[j]
                deep = (height_j <= TANGLED[0]) & (height_j < height_i - 0.05)
                if not (deep & (ix >= x1) & (ix < x2) & (iy >= y1) & (iy < y2)).any():
                    continue  # nothing of line i sits deep in line j
                part = before[y1:y2, x1:x2]
                yy, xx = np.mgrid[y1:y2, x1:x2]
                to_i = np.abs(yy - (bands[i][0] * xx + bands[i][1])) / h
                to_j = np.abs(yy - (bands[j][0] * xx + bands[j][1])) / self.h[j]
                mine = part == i
                far = (mine & (to_j < to_i - 0.05)).astype(np.uint8)
                if not far.any() or not (part == j).any():
                    continue
                gap = cv2.distanceTransform((part != j).astype(np.uint8), cv2.DIST_L2, 3) / self.h[j]
                n, pieces, stats, _ = cv2.connectedComponentsWithStats(far, connectivity=8)
                for c in range(1, n):
                    x, y, w, hh, _ = stats[c]
                    if max(w, hh) < 0.12 * h:
                        continue
                    around = np.s_[max(y - 2, 0):y + hh + 2, max(x - 2, 0):x + w + 2]
                    piece = pieces[around] == c
                    d, g = to_j[around][piece].min(), gap[around][piece].min()
                    if d > TANGLED[0] or g > max(CLOSE, 2 * CLOSE * (d <= CORE / 2), TANGLED[1]):
                        continue
                    ring = (cv2.dilate(piece.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & ~piece & mine[around]
                    joints = cv2.connectedComponents(ring.astype(np.uint8), connectivity=8)[0] - 1
                    sure = d <= DEEP and g <= CLOSE
                    if sure and joints != 2:
                        owner[y1:y2, x1:x2][around][piece] = j
                    elif sure or d <= CORE / 2 or (joints > 2 and g <= TANGLED[1]):
                        ys, xs = np.nonzero(piece)
                        self.shared[j].append((ys + y1 + around[0].start, xs + x1 + around[1].start))

    def view(self, i: int) -> list[int]:
        """The part of the page a reviewer can bring ink back from: the box and a line height around it."""
        H, W = self.img.shape[:2]
        x1, y1, x2, y2 = self.boxes[i]
        g = int(self.h[i] / self.k)
        return [max(x1 - g, 0), max(y1 - g, 0), min(x2 + g, W), min(y2 + g, H)]

    def cut(self, i: int, pad: int = 4, plain: bool = False, marks: list[dict] = ()):
        """Line i as an image and its place on the page [x1, y1, x2, y2], or (None, None) if its box is empty.

        plain keeps the rectangle with the neighbours' ink. marks are the reviewer's brush strokes, in
        page pixels: {"erase": bool, "r": radius, "points": [[x, y], ...]}. Later marks win."""
        H, W = self.img.shape[:2]
        k, g = self.k, GROW * self.h[i] / self.k
        x1, y1, x2, y2 = self.boxes[i]
        if min(x2, W) <= max(x1, 0) or min(y2, H) <= max(y1, 0):
            return None, None
        mine = self.owner == i
        if not plain:
            x1, y1, x2, y2 = max(x1, 0), max(y1, 0), min(x2, W), min(y2, H)
            # the box, grown (up to a limit) so that this line's strokes are whole
            lx1, ly1, lx2, ly2 = (int(max(v, 0) * k) for v in (x1 - g, y1 - g, x2 + g, y2 + g))
            for ys, xs in self.shared[i]:
                mine[ys, xs] = True
            ys, xs = np.nonzero(mine[ly1:ly2 + 1, lx1:lx2 + 1])
            if len(ys):
                x1, x2 = min(x1, (xs.min() + lx1) / k), max(x2, (xs.max() + lx1 + 1) / k)
                y1, y2 = (ys.min() + ly1) / k, (ys.max() + ly1 + 1) / k
            # and so that ink the reviewer brought back is inside
            vx1, vy1, vx2, vy2 = self.view(i)
            for m in marks:
                if m["erase"]:
                    continue
                (mx1, my1), (mx2, my2) = np.min(m["points"], 0) - m["r"], np.max(m["points"], 0) + m["r"]
                mx1, my1, mx2, my2 = max(mx1, vx1), max(my1, vy1), min(mx2, vx2), min(my2, vy2)
                if mx1 < mx2 and my1 < my2:
                    x1, y1, x2, y2 = min(x1, mx1), min(y1, my1), max(x2, mx2), max(y2, my2)
        x1, y1 = int(max(x1 - pad, 0)), int(max(y1 - pad, 0))
        x2, y2 = int(min(np.ceil(x2) + pad, W)), int(min(np.ceil(y2) + pad, H))
        photo = out = self.img[y1:y2, x1:x2]

        sy = np.minimum((np.arange(y1, y2) * k).astype(int), self.owner.shape[0] - 1)
        sx = np.minimum((np.arange(x1, x2) * k).astype(int), self.owner.shape[1] - 1)
        own = self.owner[np.ix_(sy, sx)]
        own[mine[np.ix_(sy, sx)]] = i
        brushed = _paint(marks, out.shape[:2], x1, y1)
        erased, restored = brushed == ERASED, brushed == RESTORED
        bx = self.boxes[i]
        inside = np.zeros(own.shape, bool)
        inside[max(bx[1] - y1, 0):max(bx[3] - y1, 0), max(bx[0] - x1, 0):max(bx[2] - x1, 0)] = True
        foreign = (own >= 0) & (own != i) | ((own == -2) & ~inside)
        if plain:
            foreign[:] = False
        if foreign.any() or erased.any():
            r = max(2, int(round(0.05 * self.h[i] / k)))
            around = np.ones((2 * r + 1, 2 * r + 1), np.uint8)
            hole = cv2.dilate(foreign.astype(np.uint8), around)
            hole[cv2.dilate((own == i).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0] = 0
            # paper colour: a wide average of the pixels that are nobody's ink
            clean = cv2.dilate((own != -1).astype(np.uint8), around) == 0
            clean = (clean & ~erased).astype(np.float32)
            sigma = max(3.0, 0.2 * self.h[i] / k)
            weight = cv2.GaussianBlur(clean, (0, 0), sigma) + 1e-4
            mean = out[clean > 0].mean(0) if clean.any() else np.median(out.reshape(-1, 3), axis=0)
            total = cv2.GaussianBlur(out.astype(np.float32) * clean[..., None], (0, 0), sigma) + 1e-4 * mean
            alpha = cv2.GaussianBlur(hole.astype(np.float32), (0, 0), r / 2)
            alpha = np.maximum(alpha, hole)
            alpha[own == i] = 0
            alpha[erased] = 1
            alpha = alpha[..., None]
            out = (out * (1 - alpha) + total / weight[..., None] * alpha).clip(0, 255).astype(np.uint8)
        if restored.any():
            out = np.where(restored[..., None], photo, out)
        return Image.fromarray(out), [x1, y1, x2, y2]


def _paint(marks: list[dict], shape: tuple[int, int], x0: int, y0: int) -> np.ndarray:
    """Per pixel of a crop at (x0, y0): 0, ERASED or RESTORED, whichever the reviewer brushed last."""
    brushed = np.zeros(shape, np.uint8)
    for m in marks:
        value, r = ERASED if m["erase"] else RESTORED, m["r"]
        points = np.array(m["points"], np.int32) - (x0, y0)
        for p in points[[0, -1]]:
            cv2.circle(brushed, (int(p[0]), int(p[1])), r, value, -1)
        if len(points) > 1:
            cv2.polylines(brushed, [points.astype(np.int32)], False, value, 2 * r + 1)
    return brushed


def cut_lines(img: Image.Image, lines: list[dict], pad: int = 4) -> list[Image.Image | None]:
    """One image per line of a page, with the reviewer's marks. Lines marked "plain" keep their rectangle."""
    if not lines:
        return []
    cutter = LineCutter(img, [l["bbox"] for l in lines])
    return [cutter.cut(i, pad, l.get("plain", False), l.get("marks", ()))[0] for i, l in enumerate(lines)]
