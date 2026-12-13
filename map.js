"use strict";

class DeploymentMap {
  constructor(canvas, { onFire, onSite }) {
    this.canvas = canvas;
    this.onFire = onFire;
    this.onSite = onSite;
    this.ctx = canvas.getContext("2d");
    this.pan = [0, 0];
    this.zoom = 1;
    this.opts = { sites: [], view: "network", layerGIS: true, layerOSM: true, layerLink: true };
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener("wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      this.magnify(event.deltaY < 0 ? 1.25 : .8, event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      this.drag = { x: event.clientX, y: event.clientY, pan: [...this.pan], moved: false, id: event.pointerId };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", event => {
      if (this.drag?.id !== event.pointerId) return;
      const dx = event.clientX - this.drag.x, dy = event.clientY - this.drag.y;
      if (!this.drag.moved && Math.hypot(dx, dy) < 4) return;
      this.drag.moved = true;
      canvas.classList.add("dragging");
      this.pan = [this.drag.pan[0] + dx, this.drag.pan[1] + dy];
      this.schedule();
    });
    canvas.addEventListener("pointerup", event => {
      if (this.drag?.id !== event.pointerId) return;
      const moved = this.drag.moved;
      this.drag = null;
      canvas.classList.remove("dragging");
      if (!moved) {
        const rect = canvas.getBoundingClientRect();
        this.pick(event.clientX - rect.left, event.clientY - rect.top);
      }
    });
    canvas.addEventListener("pointercancel", () => { this.drag = null; canvas.classList.remove("dragging"); });
    canvas.addEventListener("keydown", event => {
      const offsets = { ArrowUp: [0, 32], ArrowDown: [0, -32], ArrowLeft: [32, 0], ArrowRight: [-32, 0] };
      const offset = offsets[event.key];
      if (!offset || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.pan = this.pan.map((value, i) => value + offset[i]);
      this.schedule();
    });
  }

  setScene(scene) {
    this.grid = scene.grid;
    const grid = this.grid;
    this.center = [(grid.x1 + grid.x0) / 2, (grid.y1 + grid.y0) / 2];
    const toXY = path => path.map(([lon, lat]) => grid.xy(lon, lat));
    const projectLayers = layers => layers.map(([kind, path]) => {
      const points = toXY(path);
      const bounds = points.reduce(([x0, y0, x1, y1], [x, y]) =>
        [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]);
      return { kind, points, bounds };
    });
    this.gis = projectLayers(scene.roads);
    this.osm = projectLayers(scene.osm);
    this.labels = scene.labels.map(([lon, lat, name]) => ({ point: grid.xy(lon, lat), name }));
    this.woodAreas = (scene.forestBoundary?.areas || []).map(({ outer, holes }) => [outer, ...holes.map(hole => hole.ring)].map(toXY));
    this.terrain = this.makeTerrain();
    this.fit();
  }

  makeTerrain() {
    const { width, height, rows, zMin, zMax, cell, forestMode } = this.grid;
    if (width * height > 3000000) return null;
    const terrain = document.createElement("canvas");
    terrain.width = width; terrain.height = height;
    const context = terrain.getContext("2d");
    const bitmap = context.createImageData(width, height);
    const cover = { 10: [30, 66, 48], 20: [48, 70, 44], 30: [62, 82, 52], 40: [71, 81, 49],
      50: [71, 77, 68], 60: [86, 81, 63], 80: [36, 75, 91], 90: [37, 73, 67], 95: [39, 72, 66] };
    for (const row of rows) {
      const { ix, iy, z, land } = row;
      const index = ((height - 1 - iy) * width + ix) * 4;
      const xRelief = (cell(ix + 1, iy)?.z ?? z) - z;
      const yRelief = (cell(ix, iy + 1)?.z ?? z) - z;
      const shade = Math.max(-17, Math.min(14, (xRelief - yRelief) * .9));
      const level = 24 * (z - zMin) / Math.max(1, zMax - zMin);
      const base = row.forest ? [36, 88, 56] : forestMode !== "tree" && land === 10 ? [46, 65, 53] : cover[land] || [53, 71, 59];
      base.forEach((value, band) => bitmap.data[index + band] = value + shade + level);
      bitmap.data[index + 3] = 255;
    }
    context.putImageData(bitmap, 0, 0);
    return terrain;
  }

  setOptions(opts) {
    Object.assign(this.opts, opts);
    this.canvas.classList.toggle("fire-picking", Boolean(this.opts.picking));
    this.schedule();
  }

  fit() {
    this.zoom = 1;
    this.pan = [0, 0];
    this.schedule();
  }

  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    this.width = width; this.height = height; this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(height * this.dpr));
    this.schedule();
  }

  schedule() {
    if (this.request) return;
    this.request = requestAnimationFrame(() => { this.request = 0; this.draw(); });
  }

  magnify(factor, x = this.width / 2, y = this.height / 2) {
    if (!this.grid || !this.width) return;
    const target = Math.max(.6, Math.min(9, this.zoom * factor));
    const ratio = target / this.zoom;
    const dx = x - this.width / 2, dy = y - this.height / 2;
    this.pan = [dx - (dx - this.pan[0]) * ratio, dy - (dy - this.pan[1]) * ratio];
    this.zoom = target;
    this.schedule();
  }

  get scale() {
    const { width, height, step } = this.grid;
    return this.zoom * Math.min(this.width / (width * step + 550), this.height / (height * step + 550));
  }

  project(x, y) {
    const scale = this.scale;
    return [(x - this.center[0]) * scale + this.width / 2 + this.pan[0],
      (this.center[1] - y) * scale + this.height / 2 + this.pan[1]];
  }

  unproject(x, y) {
    const scale = this.scale;
    return [this.center[0] + (x - this.width / 2 - this.pan[0]) / scale,
      this.center[1] - (y - this.height / 2 - this.pan[1]) / scale];
  }

  pick(x, y) {
    if (!this.grid) return;
    if (this.opts.picking) {
      this.onFire(...this.grid.lonLat(...this.unproject(x, y)));
      return;
    }
    let found;
    let min = 12;
    for (const row of this.opts.sites) {
      const [px, py] = this.project(row.x, row.y);
      const distance = Math.hypot(px - x, py - y);
      if (distance < min || (found && distance === min && row.isNode && !found.isNode)) { min = distance; found = row; }
    }
    if (found) this.onSite(found);
  }

  path(points) {
    const ctx = this.ctx;
    ctx.beginPath();
    for (const [i, point] of points.entries()) {
      const [x, y] = this.project(...point);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
  }

  vectors(layers, enabledKinds, gis = false) {
    const ctx = this.ctx;
    const [left, top] = this.unproject(-4, -4), [right, bottom] = this.unproject(this.width + 4, this.height + 4);
    const styles = {
      road: gis ? ["#c6b48c4d", .55] : ["#e6d7a878", .8],
      major: gis ? ["#e6c58e93", .85] : ["#fad695ae", 1.25],
      rail: gis ? ["#f6a9a0a3", 1] : ["#ffa59cc7", 1.2],
      stream: ["#8cc3deba", .75], water: ["#437c939f", 0], green: ["#58a36443", 0]
    };
    const sorted = new Map(enabledKinds.map(kind => [kind, []]));
    for (const line of layers) {
      const [x0, y0, x1, y1] = line.bounds;
      if (x1 < left || y1 < bottom || x0 > right || y0 > top) continue;
      sorted.get(line.kind)?.push(line.points);
    }
    for (const [kind, paths] of sorted) {
      const [color, width] = styles[kind];
      ctx.lineWidth = width || 1;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.setLineDash(kind === "rail" ? [3, 3] : []);
      for (const points of paths) {
        this.path(points);
        if (width) ctx.stroke();
        else ctx.fill();
      }
    }
    ctx.setLineDash([]);
  }

  marker(x, y, radius, color, star = false) {
    const ctx = this.ctx;
    ctx.beginPath();
    if (star) {
      for (let i = 0; i < 10; i++) {
        const r = radius * (i % 2 ? .44 : 1), a = -Math.PI / 2 + i * Math.PI / 5;
        const px = x + r * Math.cos(a), py = y + r * Math.sin(a);
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      }
      ctx.closePath();
    } else ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = "#0b231e";
    ctx.lineWidth = star ? 1.5 : .65;
    ctx.stroke();
  }

  draw() {
    if (!this.grid || !this.width || !this.height) return;
    const { ctx, width, height, dpr, grid, opts, scale } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#122c24";
    ctx.fillRect(0, 0, width, height);
    if (this.terrain) {
      const [x, y] = this.project(grid.x0 - grid.step / 2, grid.y0 + (grid.height - .5) * grid.step);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.terrain, x, y, grid.width * grid.step * scale, grid.height * grid.step * scale);
    }
    if (opts.layerOSM) {
      this.vectors(this.osm, ["green", "water"]);
      ctx.fillStyle = "#79d88d22";
      ctx.strokeStyle = "#9de69be5";
      ctx.lineWidth = 1.45;
      for (const rings of this.woodAreas) {
        ctx.beginPath();
        for (const ring of rings) {
          for (const [i, point] of ring.entries()) {
            const [x, y] = this.project(...point);
            if (i) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          }
          ctx.closePath();
        }
        ctx.fill("evenodd");
        ctx.stroke();
      }
    }
    if (opts.layerGIS) this.vectors(this.gis, ["road", "major", "rail"], true);
    if (opts.layerOSM) this.vectors(this.osm, ["stream", "road", "major", "rail"]);
    if (opts.layerOSM) {
      ctx.font = '11px "Microsoft YaHei", sans-serif';
      for (const { point, name } of this.labels) {
        const [x, y] = this.project(...point);
        if (x < -100 || x > width || y < 0 || y > height) continue;
        ctx.strokeStyle = "#112721";
        ctx.fillStyle = "#eef5e6";
        ctx.lineWidth = 2.5;
        ctx.strokeText(name, x + 3, y - 4);
        ctx.fillText(name, x + 3, y - 4);
      }
    }
    if (opts.fire) {
      const [x, y] = this.project(opts.fire.x, opts.fire.y);
      ctx.setLineDash([5, 6]);
      for (const radius of [2000, 5000]) {
        ctx.beginPath();
        ctx.arc(x, y, radius * scale, 0, Math.PI * 2);
        ctx.strokeStyle = radius === 2000 ? "#f29b78cd" : "#e6f5e895";
        ctx.lineWidth = 1.15;
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (opts.view === "network" && opts.layerLink) {
      ctx.lineWidth = opts.sites.length > 500 ? .65 : 1;
      ctx.globalAlpha = opts.sites.length > 500 ? .34 : .54;
      for (const row of opts.sites) {
        if (row.isNode) continue;
        this.path([[row.x, row.y], [row.node.x, row.node.y]]);
        ctx.strokeStyle = opts.color(row.sector);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    const selected = opts.sites.find(row => row.rank === opts.selected);
    const radius = opts.sites.length > 1000 ? 2.2 : opts.sites.length > 300 ? 3 : 3.8;
    for (const row of [...opts.sites].reverse()) {
      const [x, y] = this.project(row.x, row.y);
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;
      const color = opts.view === "network" ? opts.color(row.sector) :
        "hsl(" + (36 + 137 * (row.rank - 1) / Math.max(1, opts.sites.length - 1)) + " 83% 67%)";
      this.marker(x, y, radius, color);
    }
    if (opts.view === "network") {
      for (const row of opts.sites.filter(site => site.isNode)) {
        this.marker(...this.project(row.x, row.y), 9, opts.color(row.sector), true);
      }
    }
    if (selected) {
      ctx.beginPath();
      ctx.arc(...this.project(selected.x, selected.y), 12, 0, 2 * Math.PI);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 1.9;
      ctx.stroke();
    }
    if (opts.fire) {
      const [x, y] = this.project(opts.fire.x, opts.fire.y);
      this.marker(x, y, 8.5, "#f78966");
      ctx.strokeStyle = "#32160e";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - 4, y); ctx.lineTo(x + 4, y);
      ctx.moveTo(x, y - 4); ctx.lineTo(x, y + 4);
      ctx.stroke();
    }
    const distance = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].filter(m => m * scale <= 100).at(-1) || 20;
    document.getElementById("scale-label").textContent = distance >= 1000 ? distance / 1000 + " km" : distance + " m";
    document.getElementById("scale-bar").style.width = Math.round(distance * scale) + "px";
  }
}
