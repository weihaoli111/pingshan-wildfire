"use strict";

const Wildfire = (() => {
  const columns = ["lon", "lat", "elevation_m", "slope_deg", "relief_m", "land_code", "road_dist_m", "rail_dist_m"];
  const treeCover = 10;
  const radians = Math.PI / 180;
  const earth = 6378137;
  const eccentricity = 0.006694379990141;
  const utmScale = 0.9996;

  function createProjection(lon, lat, epsg) {
    const code = Number(String(epsg || "").match(/^EPSG:(32[67]\d{2})$/i)?.[1]);
    const zone = code ? code % 100 : Math.min(60, Math.floor((lon + 180) / 6) + 1);
    if (zone < 1 || zone > 60) throw new Error("UTM 分带无效。");
    const center = (zone * 6 - 183) * radians;
    const south = code ? code >= 32700 : lat < 0;
    const e = eccentricity;
    const ep = e / (1 - e);
    const m1 = 1 - e / 4 - 3 * e ** 2 / 64 - 5 * e ** 3 / 256;
    function xy(longitude, latitude) {
      const phi = latitude * radians;
      const sin = Math.sin(phi), cos = Math.cos(phi);
      const n = earth / Math.sqrt(1 - e * sin ** 2);
      const t = Math.tan(phi) ** 2, c = ep * cos ** 2;
      const longitudeOffset = ((longitude * radians - center + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const a = cos * longitudeOffset;
      const m = earth * (m1 * phi - (3 * e / 8 + 3 * e ** 2 / 32 + 45 * e ** 3 / 1024) * Math.sin(2 * phi)
        + (15 * e ** 2 / 256 + 45 * e ** 3 / 1024) * Math.sin(4 * phi) - 35 * e ** 3 / 3072 * Math.sin(6 * phi));
      return [
        500000 + utmScale * n * (a + (1 - t + c) * a ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep) * a ** 5 / 120),
        (south ? 10000000 : 0) + utmScale * (m + n * Math.tan(phi) * (a ** 2 / 2 + (5 - t + 9 * c + 4 * c ** 2) * a ** 4 / 24
          + (61 - 58 * t + t ** 2 + 600 * c - 330 * ep) * a ** 6 / 720))
      ];
    }
    function lonLat(x, y) {
      const mu = (y - (south ? 10000000 : 0)) / (utmScale * earth * m1);
      const e1 = (1 - Math.sqrt(1 - e)) / (1 + Math.sqrt(1 - e));
      const foot = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
        + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + 151 * e1 ** 3 / 96 * Math.sin(6 * mu)
        + 1097 * e1 ** 4 / 512 * Math.sin(8 * mu);
      const s = Math.sin(foot), cos = Math.cos(foot);
      const t = Math.tan(foot) ** 2, c = ep * cos ** 2;
      const n = earth / Math.sqrt(1 - e * s ** 2), r = earth * (1 - e) / (1 - e * s ** 2) ** 1.5;
      const d = (x - 500000) / (n * utmScale);
      const phi = foot - n * Math.tan(foot) / r * (d ** 2 / 2 - (5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * ep) * d ** 4 / 24
        + (61 + 90 * t + 298 * c + 45 * t ** 2 - 252 * ep - 3 * c ** 2) * d ** 6 / 720);
      const lambda = center + (d - (1 + 2 * t + c) * d ** 3 / 6 + (5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * ep + 24 * t ** 2) * d ** 5 / 120) / cos;
      return [((lambda / radians + 540) % 360) - 180, phi / radians];
    }
    return { xy, lonLat, code: (south ? 32700 : 32600) + zone };
  }

  function readGrid(csv, meta = {}, forestBoundary = null) {
    const lines = csv.trim().split(/\r?\n/);
    const split = line => line.split(",").map(value => value.trim().replace(/^"|"$/g, ""));
    const header = split(lines.shift().replace(/^\uFEFF/, ""));
    const fields = columns.map(name => header.indexOf(name));
    const forestField = header.indexOf("natural_forest");
    const hasForestOrigin = forestField >= 0;
    const forestMode = forestBoundary ? "osm" : hasForestOrigin ? "grid" : "tree";
    if (fields.includes(-1)) throw new Error("网格 CSV 缺少字段：" + columns.filter((_, i) => fields[i] < 0).join("、"));
    if (lines.length > 300000) throw new Error("单次最多读取 30 万个网格，请先裁剪到案例区域。");
    const rows = [];
    for (const [i, line] of lines.entries()) {
      if (!line.trim()) continue;
      const parts = split(line);
      const values = fields.map(index => parts[index] === "" ? NaN : Number(parts[index]));
      const [lon, lat, z, slope, relief, land, road, rail] = values;
      if (!values.every(Number.isFinite) || lon < -180 || lon > 180 || lat < -80 || lat > 84 ||
          slope < 0 || slope > 90 || relief < 0 || !Number.isInteger(land) || road < 0 || rail < 0) {
        throw new Error("网格 CSV 第 " + (i + 2) + " 行有无效数值。");
      }
      if (hasForestOrigin && !["0", "1"].includes(parts[forestField])) {
        throw new Error("网格 CSV 第 " + (i + 2) + " 行的 natural_forest 需填写 0 或 1。");
      }
      const forest = forestBoundary ? forestBoundary.contains(lon, lat) :
        hasForestOrigin ? parts[forestField] === "1" : land === treeCover;
      rows.push({ id: i, lon, lat, z, slope, relief, land, road, rail, forest });
    }
    if (!rows.length) throw new Error("网格 CSV 没有数据。");
    const step = Number(meta.cell_size_m ?? 50);
    if (!Number.isFinite(step) || step < 10 || step > 1000) throw new Error("网格边长需要介于 10–1000 米。");
    const projection = createProjection(rows[0].lon, rows[0].lat, meta.grid_projection);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, zMin = Infinity, zMax = -Infinity;
    for (const row of rows) {
      [row.x, row.y] = projection.xy(row.lon, row.lat);
      x0 = Math.min(x0, row.x); x1 = Math.max(x1, row.x);
      y0 = Math.min(y0, row.y); y1 = Math.max(y1, row.y);
      zMin = Math.min(zMin, row.z); zMax = Math.max(zMax, row.z);
    }
    if (Math.max(x1 - x0, y1 - y0) > 150000) throw new Error("网格覆盖跨度超过 150 km，请先裁剪案例区域。");
    const width = Math.round((x1 - x0) / step) + 1;
    const height = Math.round((y1 - y0) / step) + 1;
    const cells = new Map();
    for (const row of rows) {
      const ix = Math.round((row.x - x0) / step);
      const iy = Math.round((row.y - y0) / step);
      if (Math.abs(row.x - x0 - ix * step) > step * .18 || Math.abs(row.y - y0 - iy * step) > step * .18) {
        throw new Error("网格中心未对齐。请检查分辨率及 UTM 投影，可在 sources_and_quality.json 中指定。");
      }
      const index = iy * width + ix;
      if (cells.has(index)) throw new Error("CSV 内有重叠的网格中心。");
      cells.set(index, row);
      row.ix = ix; row.iy = iy;
    }
    function cell(ix, iy) {
      if (ix >= 0 && iy >= 0 && ix < width && iy < height) return cells.get(iy * width + ix);
    }
    return { rows, x0, y0, x1, y1, width, height, step, zMin, zMax, cell, hasForestOrigin, forestMode, ...projection };
  }

  function firePoint(grid, lon, lat) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -80 || lat > 84) {
      throw new Error("请输入有效的 WGS84 经纬度。");
    }
    const [x, y] = grid.xy(lon, lat);
    const gx = (x - grid.x0) / grid.step, gy = (y - grid.y0) / grid.step;
    if (gx < -.51 || gy < -.51 || gx > grid.width - .49 || gy > grid.height - .49) throw new Error("该火点超出当前 GIS 网格。请导入该地区的数据。");
    const ix = Math.floor(gx), iy = Math.floor(gy);
    const corners = [grid.cell(ix, iy), grid.cell(ix + 1, iy), grid.cell(ix, iy + 1), grid.cell(ix + 1, iy + 1)];
    if (corners.every(Boolean)) {
      const dx = gx - ix, dy = gy - iy;
      const z = (corners[0].z * (1 - dx) + corners[1].z * dx) * (1 - dy) +
        (corners[2].z * (1 - dx) + corners[3].z * dx) * dy;
      return { x, y, z, lon, lat, elevationMethod: "双线性插值" };
    }
    let nearest, best = grid.step * 1.5;
    for (let cx = ix - 1; cx <= ix + 2; cx++) {
      for (let cy = iy - 1; cy <= iy + 2; cy++) {
        const row = grid.cell(cx, cy);
        const distance = row ? Math.hypot(row.x - x, row.y - y) : Infinity;
        if (distance < best) { nearest = row; best = distance; }
      }
    }
    if (!nearest) throw new Error("火点附近缺少有效高程网格。请换点或补充数据。");
    return { x, y, z: nearest.z, lon, lat, elevationMethod: "最近网格" };
  }

  function coverage(grid, fire) {
    const { x0, y0, step } = grid;
    let complete = 0, expected = 0;
    for (let i = Math.ceil((fire.x - 5000 - x0) / step); i <= (fire.x + 5000 - x0) / step; i++) {
      for (let j = Math.ceil((fire.y - 5000 - y0) / step); j <= (fire.y + 5000 - y0) / step; j++) {
        const square = (x0 + i * step - fire.x) ** 2 + (y0 + j * step - fire.y) ** 2;
        if (square < 4000000 || square > 25000000) continue;
        expected++;
        if (grid.cell(i, j)) complete++;
      }
    }
    return expected ? complete / expected : 0;
  }

  function normalizeWeights(values) {
    const sum = values.reduce((a, b) => a + b, 0);
    return values.map(value => sum > 1e-12 ? value / sum : 1 / values.length);
  }

  function critic(matrix) {
    const count = matrix[0].length;
    const means = matrix.map(col => col.reduce((sum, v) => sum + v, 0) / count);
    const centered = matrix.map((col, i) => col.map(v => v - means[i]));
    const deviations = centered.map(col => Math.sqrt(col.reduce((sum, v) => sum + v * v, 0)));
    return normalizeWeights(centered.map((col, i) => {
      if (!deviations[i]) return 0;
      let conflict = 0;
      for (const [j, peer] of centered.entries()) {
        if (i === j || !deviations[j]) continue;
        const relation = col.reduce((sum, v, index) => sum + v * peer[index], 0) / (deviations[i] * deviations[j]);
        conflict += 1 - Math.max(-1, Math.min(1, relation));
      }
      return deviations[i] * conflict;
    }));
  }

  function toPercentile(values) {
    if (values.length < 2) return values.map(() => 1);
    const order = values.map((_, i) => i).sort((a, b) => values[a] - values[b] || a - b);
    const normalized = Array(values.length);
    for (let i = 0; i < order.length;) {
      let end = i + 1;
      while (end < order.length && values[order[end]] === values[order[i]]) end++;
      const value = 1 - (i + end - 1) / (2 * (order.length - 1));
      for (; i < end; i++) normalized[order[i]] = value;
    }
    return normalized;
  }

  function score(matrix, weights, weightedSum) {
    const weighted = matrix.map((col, i) => col.map(v => v * weights[i]));
    if (weightedSum) return weighted[0].map((_, i) => weighted.reduce((sum, col) => sum + col[i], 0));
    const extrema = weighted.map(col => col.reduce(([low, high], v) => [Math.min(low, v), Math.max(high, v)], [Infinity, -Infinity]));
    return weighted[0].map((_, i) => {
      let bad = 0, good = 0;
      for (const [j, [low, high]] of extrema.entries()) {
        bad += (weighted[j][i] - low) ** 2;
        good += (weighted[j][i] - high) ** 2;
      }
      const distance = Math.sqrt(bad) + Math.sqrt(good);
      return distance ? Math.sqrt(bad) / distance : .5;
    });
  }

  function rankings(grid, fire, railBuffer) {
    const pool = [];
    for (const row of grid.rows) {
      if (!row.forest || row.slope > 20 || row.rail < railBuffer) continue;
      const distance = Math.hypot(row.x - fire.x, row.y - fire.y);
      if (distance < 2000 || distance > 5000) continue;
      pool.push({ ...row, distance, height: Math.abs(row.z - fire.z) });
    }
    if (!pool.length) return { order: [[], [], []], weights: [[], [], []] };
    const raw = ["slope", "relief", "distance", "road", "height"].map(key => pool.map(row => row[key]));
    const minmax = raw.map(col => {
      const [lo, hi] = col.reduce(([low, high], v) => [Math.min(low, v), Math.max(high, v)], [Infinity, -Infinity]);
      return col.map(v => hi === lo ? 1 : (hi - v) / (hi - lo));
    });
    const percentile = raw.map(toPercentile);
    const entropy = minmax.map(col => {
      const sum = col.reduce((total, value) => total + value, 0);
      if (!sum || col.length < 2) return 0;
      return Math.max(0, 1 + col.reduce((total, value) => {
        const p = value / sum;
        return total + (p ? p * Math.log(p) : 0);
      }, 0) / Math.log(col.length));
    });
    const weights = [critic(minmax), critic(percentile), normalizeWeights(entropy)];
    const matrices = [minmax, percentile, minmax];
    const order = matrices.map((matrix, i) => {
      const scores = score(matrix, weights[i], i === 2);
      return pool.map((row, j) => ({ ...row, score: scores[j] }))
        .sort((a, b) => b.score - a.score || a.id - b.id)
        .map((row, j) => ({ ...row, rank: j + 1 }));
    });
    return { order, weights };
  }

  const planar = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
  const space = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const mean = rows => ({
    x: rows.reduce((total, row) => total + row.x, 0) / rows.length,
    y: rows.reduce((total, row) => total + row.y, 0) / rows.length
  });

  function medianSplit(rows, count) {
    if (count === 1) return [rows];
    const bounds = rows.reduce(([xmin, xmax, ymin, ymax], p) =>
      [Math.min(xmin, p.x), Math.max(xmax, p.x), Math.min(ymin, p.y), Math.max(ymax, p.y)],
    [Infinity, -Infinity, Infinity, -Infinity]);
    const axis = bounds[1] - bounds[0] >= bounds[3] - bounds[2] ? "x" : "y";
    const sorted = [...rows].sort((a, b) => a[axis] - b[axis] || a.rank - b.rank);
    const left = Math.floor(count / 2);
    const cut = Math.round(rows.length * left / count);
    return [...medianSplit(sorted.slice(0, cut), left), ...medianSplit(sorted.slice(cut), count - left)];
  }

  function balanced(rows, count) {
    if (count === 1) return [rows];
    let centers = medianSplit(rows, count).map(mean);
    const targets = centers.map((_, i) => Math.floor(rows.length / count) + (i < rows.length % count ? 1 : 0));
    let groups;
    let signature = "";
    for (let turn = 0; turn < 18; turn++) {
      groups = centers.map(() => []);
      const choices = rows.map(row => {
        const near = centers.map((center, i) => ({ i, cost: planar(row, center) })).sort((a, b) => a.cost - b.cost || a.i - b.i);
        return { row, near, regret: near[1].cost - near[0].cost };
      }).sort((a, b) => b.regret - a.regret || a.row.rank - b.row.rank);
      for (const { row, near } of choices) {
        const { i } = near.find(({ i }) => groups[i].length < targets[i]);
        groups[i].push(row);
      }
      const next = groups.map(group => group.map(row => row.rank).sort((a, b) => a - b).join(",")).join("/");
      if (next === signature) break;
      signature = next;
      centers = groups.map(mean);
    }
    return groups;
  }

  function spatialTree(rows, depth = 0) {
    if (!rows.length) return null;
    const axis = depth % 2 ? "y" : "x";
    rows.sort((a, b) => a[axis] - b[axis] || a.rank - b.rank);
    const i = rows.length >> 1;
    return { row: rows[i], axis, left: spatialTree(rows.slice(0, i), depth + 1), right: spatialTree(rows.slice(i + 1), depth + 1) };
  }

  function nearestRows(tree, row) {
    const best = [];
    function search(node) {
      if (!node) return;
      const offset = row[node.axis] - node.row[node.axis];
      search(offset < 0 ? node.left : node.right);
      const distance = planar(row, node.row);
      if (node.row !== row && (best.length < 8 || best[7].distance >= distance)) {
        best.push({ row: node.row, distance });
        best.sort((a, b) => a.distance - b.distance || a.row.rank - b.row.rank);
        if (best.length > 8) best.pop();
      }
      if (best.length < 8 || offset ** 2 <= best[7].distance) search(offset < 0 ? node.right : node.left);
    }
    search(tree);
    return best.map(item => item.row);
  }

  function partition(rows, count) {
    let groups = balanced(rows, count);
    if (count === 1 || rows.length < 6) return { groups, fallback: false, repaired: 0 };
    const tree = spatialTree([...rows]);
    const neighbors = rows.map(row => nearestRows(tree, row));
    const labels = new Map();
    const relabel = () => groups.forEach((group, i) => group.forEach(row => labels.set(row, i)));
    function dominant(i) {
      const votes = Array(count).fill(0);
      neighbors[i].forEach(row => votes[labels.get(row)]++);
      const label = votes.findIndex(value => value >= 5);
      return label >= 0 && label !== labels.get(rows[i]) ? label : -1;
    }
    relabel();
    const fallback = rows.filter((_, i) => dominant(i) >= 0).length / rows.length >= .2;
    if (fallback) { groups = medianSplit(rows, count); relabel(); }
    const counts = groups.map(group => group.length);
    let repaired = 0;
    for (const [i, row] of rows.entries()) {
      const from = labels.get(row), to = dominant(i);
      if (to < 0 || counts[from] <= Math.max(1, Math.floor(rows.length / count) - 2) ||
          counts[to] >= Math.ceil(rows.length / count) + 2) continue;
      labels.set(row, to);
      counts[from]--; counts[to]++;
      repaired++;
    }
    groups = counts.map(() => []);
    rows.forEach(row => groups[labels.get(row)].push(row));
    return { groups, fallback, repaired };
  }

  function nodeCount(n, beta) {
    return n ? Math.min(4, Math.max(1, Math.ceil(n / beta))) : 0;
  }

  function capacity(windowMinutes, pads, serviceMinutes) {
    const quotient = windowMinutes * pads / serviceMinutes;
    return 1 + Math.floor(quotient + Number.EPSILON * Math.max(1, quotient) * 4);
  }

  function assign(rows, medoids) {
    return rows.map(row => {
      let best = medoids[0], cost = space(row, best);
      for (const node of medoids.slice(1)) {
        const distance = space(row, node);
        if (distance < cost) { best = node; cost = distance; }
      }
      return { row, best, cost };
    });
  }

  function medoidFor(rows) {
    const sorted = [...rows].sort((a, b) => a.x - b.x || a.y - b.y || a.rank - b.rank);
    const candidates = sorted.length > 400 ? Array.from({ length: 96 }, (_, i) =>
      sorted[Math.round(i * (sorted.length - 1) / 95)]) : sorted;
    let best = candidates[0], value = Infinity;
    for (const test of candidates) {
      const total = rows.reduce((sum, row) => sum + space(row, test), 0);
      if (total < value || (total === value && test.rank < best.rank)) { value = total; best = test; }
    }
    return best;
  }

  function medoidsFor(rows, count) {
    if (count === 1) return [medoidFor(rows)];
    let combinations = 1;
    for (let i = 1; i <= count; i++) combinations *= (rows.length - i + 1) / i;
    if (combinations * rows.length <= 1500000) {
      const matrix = rows.map(a => rows.map(b => space(a, b)));
      let best, minValue = Infinity;
      function check(start, picked) {
        if (picked.length === count) {
          const cost = matrix.reduce((total, row) => total + Math.min(...picked.map(i => row[i])), 0);
          if (cost < minValue) { best = picked.map(i => rows[i]); minValue = cost; }
          return;
        }
        for (let i = start; i <= rows.length - (count - picked.length); i++) check(i + 1, [...picked, i]);
      }
      check(0, []);
      return best;
    }
    let current = medianSplit(rows, count).map(medoidFor);
    for (let step = 0; step < 16; step++) {
      const groups = new Map(current.map(node => [node, []]));
      assign(rows, current).forEach(({ row, best }) => groups.get(best).push(row));
      const next = current.map(node => {
        const chosen = medoidFor(groups.get(node));
        const cost = candidate => groups.get(node).reduce((sum, row) => sum + space(row, candidate), 0);
        return cost(chosen) < cost(node) ? chosen : node;
      });
      if (next.every((node, i) => node === current[i])) break;
      current = next;
    }
    return current;
  }

  function deploy(rows, count, beta) {
    if (!rows.length) return { sectors: [], sites: [], fallback: false, repaired: 0 };
    const { groups, fallback, repaired } = partition(rows, Math.min(count, rows.length));
    const ordered = groups.map(group => ({ group, center: mean(group) }))
      .sort((a, b) => a.center.x - b.center.x || a.center.y - b.center.y);
    const sectors = ordered.map(({ group, center }, i) => {
      group.sort((a, b) => a.rank - b.rank);
      const n = group.length, k = nodeCount(n, beta);
      const nodes = medoidsFor(group, k);
      const assignments = assign(group, nodes);
      const loads = new Map(nodes.map(node => [node.id, 0]));
      assignments.forEach(({ best }) => loads.set(best.id, loads.get(best.id) + 1));
      const sites = assignments.map(({ row, best, cost }) => ({
        ...row, sector: i + 1, node: best, isNode: row.id === best.id, cost, load: loads.get(row.id) || 0
      }));
      return { id: i + 1, n, k, center, sites, nodes, maxLoad: Math.max(...loads.values()),
        meanCost: assignments.reduce((sum, p) => sum + p.cost, 0) / n };
    });
    return { sectors, sites: sectors.flatMap(sector => sector.sites).sort((a, b) => a.rank - b.rank), fallback, repaired };
  }

  function sorties(sites, fire, unified, service = 2.5) {
    if (!sites.length) return [];
    const nodes = sites.filter(row => row.isNode);
    const modes = [
      ["普通起降点闭环", sites, row => [row, row], unified ? 5 : 10],
      ["候选点转入中转节点", sites, row => [row, row.node], unified ? 5 : service],
      ["中转节点闭环", nodes, row => [row, row], unified ? 5 : service]
    ];
    return modes.map(([label, rows, trips, reload]) => {
      const totals = rows.reduce(([time, cycle, delivery], row) => {
        const [start, end] = trips(row);
        const arrival = space(start, fire) / (60 * 30);
        const duration = arrival + 1 + space(end, fire) / (60 * 50) + reload;
        return [time + arrival, cycle + duration, delivery + 240 / duration];
      }, [0, 0, 0]);
      return [label, rows.length, ...totals.map(value => value / rows.length)];
    });
  }

  return { readGrid, firePoint, coverage, rankings, capacity, nodeCount, deploy, sorties };
})();

if (typeof module !== "undefined") module.exports = Wildfire;
