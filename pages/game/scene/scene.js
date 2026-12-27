// 《寻找回家的路》· 断桥。先加载 contract.js，键盘与时钟由页面管理。
(() => {
  "use strict";

  function init(level) {
    return { picked: level.chips.map(() => false), count: 0, won: false, hint: "" };
  }

  function reset(state, level) {
    // R 和坠落共用此入口。角色由主循环同时重新创建。
    return init(level);
  }

  function update(state, player, dt, level) {
    if (state.won) return state;

    const half = level.player.width / 2;
    const head = player.y - level.player.height;
    function touches(left, top, right, bottom) {
      return player.x + half >= left && player.x - half <= right &&
        player.y >= top && head <= bottom;
    }

    // 闭区间相交。先结算本步所有芯片，允许最后一枚与信标在同一步命中。
    let picked = state.picked;
    const dx = level.chip.width / 2;
    const dy = level.chip.height / 2;
    for (let i = 0; i < level.chips.length; i++) {
      if (picked[i]) continue;
      const { x, y } = level.chips[i];
      if (touches(x - dx, y - dy, x + dx, y + dy)) {
        if (picked === state.picked) picked = picked.slice();
        picked[i] = true;
      }
    }
    const count = picked === state.picked ? state.count : picked.filter(Boolean).length;
    const remaining = picked.length - count;
    const { left, top, right, bottom } = level.beacon;
    const atBeacon = touches(left, top, right, bottom);
    const won = !remaining && atBeacon;
    let hint = "";
    if (remaining && atBeacon) hint = `还差 ${remaining} 枚芯片`;
    if (!remaining && !atBeacon) hint = "前往信标";
    if (!won && picked === state.picked && hint === state.hint) return state;
    return { picked, count, won, hint };
  }

  // 直接用 SVG 路径绘制矢量图形，首帧不等待网络或图片解码。
  const ink = "#122245";
  const aqua = "#50fffa";
  const shell = "#f9ffff";

  function paint(c, shape, fill, edge, width = 1) {
    const p = typeof shape === "string" ? new Path2D(shape) : shape;
    if (fill) {
      c.fillStyle = fill;
      c.fill(p);
    }
    if (edge) {
      c.strokeStyle = edge;
      c.lineWidth = width;
      c.stroke(p);
    }
  }

  function box(c, x, y, w, h, radius, fill, edge, width) {
    const p = new Path2D();
    p.roundRect(x, y, w, h, radius);
    paint(c, p, fill, edge, width);
  }

  function oval(c, x, y, rx, ry, fill, edge, width) {
    const p = new Path2D();
    p.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    paint(c, p, fill, edge, width);
  }

  function gradient(c, y1, y2, ...colors) {
    const g = c.createLinearGradient(0, y1, 0, y2);
    colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
    return g;
  }

  function glow(c, x, y, r, color) {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + "00");
    oval(c, x, y, r, r, g);
  }

  function star(c, x, y, r, color) {
    c.save();
    c.translate(x, y);
    c.scale(r, r);
    paint(c, "M0-1Q.08-.1 .78 0Q.08 .1 0 1Q-.08 .1-.78 0Q-.08-.1 0-1", color);
    c.restore();
  }

  // 远景只用冷色、弧形草坡和淡出水流，与可落脚的金色直边分开。
  function cloud(c, x, y, sx, sy, opacity) {
    c.save();
    c.translate(x, y);
    c.scale(sx, sy);
    c.globalAlpha = opacity;
    const shape = "M-118 0Q-114-3-78-4Q-72-14-51-11Q-43-26-26-22" +
      "C-16-53 26-52 34-24Q53-27 60-13Q80-15 86-4Q119-3 128 0" +
      "Q105 3 67 3Q52 12 39 8Q16 20-6 10Q-34 16-54 4Q-102 4-118 0";
    paint(c, shape, gradient(c, -30, 12, "#fffdf2", "#fff8ec", "#ffe9da"));
    paint(c, "M-51-11Q-43-26-26-22C-16-53 26-52 34-24Q24-36 9-31Q-8-35-19-15Q-34-20-51-11", "#ffffffcc");
    oval(c, 93, 9, 15, 1.5, "#fff9ee");
    oval(c, -83, -12, 9, 1.5, "#fff9ee");
    c.restore();
  }

  function windmillIsland(c, x, y, size, angle, opacity) {
    c.save();
    c.translate(x, y);
    c.scale(size, size);
    c.globalAlpha = opacity;
    paint(c, "M-96 0L-72 40-43 51-33 75-19 80-9 107 16 65 42 58 51 40 74 31 94 0Z", "#5375b3");
    paint(c, "M-96 0L-72 40-43 51-57 17-17 73-9 107-3 32 18 51 40 3Z", "#4286c6");
    paint(c, "M94 0L74 31 51 40 42 58 16 65 27 17 48 32 48 18Z", "#405eaa");
    oval(c, 0, 0, 96, 10, "#76c99d");
    oval(c, 0, -3, 95, 8, "#bfed99");
    paint(c, "M-24 1H-9L-10 151H-23Z", gradient(c, 0, 145, "#ecffff", "#b8edff99", "#b8edff00"));
    paint(c, "M-19 3V88M-29 13V53M-5 22V62", null, "#edfaff99", 2);
    for (const [tx, h, r] of [[-68,23,10],[-49,37,12],[-31,23,9],[33,32,11],[49,24,13],[65,32,9]]) {
      const ty = -h * .75;
      oval(c, tx, ty, r, h * .6, "#3da5a1");
      oval(c, tx + 2, ty - 4, r - 2, h * .49, "#56c0a9");
      paint(c, `M${tx} 0v${ty}l4-6`, null, "#468398", 2.5);
    }
    paint(c, "M-17 0L-10-65H10L18 0Z", "#ffefc5");
    paint(c, "M-10-65H1L-3 0H-17Z", "#f6b198");
    box(c, -4, -15, 9, 15, [4,4,0,0], "#5981a9");
    paint(c, "M-18-62L0-86 18-62Z", "#ff7393");
    paint(c, "M-18-62L0-86-5-62Z", "#d95781");
    c.translate(0, -50);
    c.rotate(angle);
    for (let i = 0; i < 4; i++) {
      paint(c, "M0 0V-48", null, "#5f81ae", 2);
      paint(c, "M1-9L2-48H12L6-12Z", shell);
      c.rotate(Math.PI / 2);
    }
    oval(c, 0, 0, 5, 5, "#4d71ab", "#fff2d4", 2);
    c.restore();
  }

  function balloon(c, x, y) {
    c.save();
    c.translate(x, y);
    paint(c, "M-10 23L-5 40H5L10 23M0 24V40", null, "#654f88", 1.3);
    box(c, -7, 38, 14, 10, 2, "#554889");
    box(c, -8, 37, 16, 3, 1, "#ffaf6e");
    paint(c, "M-9 28C-40 0-25-30 0-30S40 0 9 28Z", gradient(c, -30, 28, "#ff99a0", "#ff638b", "#ed497a"));
    paint(c, "M-4 28C-19-2-12-30 0-30S19-2 4 28Z", gradient(c, -30, 28, "#fffadc", "#ffda99"));
    paint(c, "M-21-9Q-19-16-13-20", null, "#ffffff9c", 3);
    box(c, -9, 26, 18, 4, 2, "#9b477b");
    c.restore();
  }

  function sky(c, level) {
    box(c, 0, 0, level.width, level.height, 0, gradient(c, 0, level.height, "#2968cb", "#92eeff", "#fff1d4"));
    glow(c, 682, 99, 328, "#fffbdadc");
    glow(c, 682, 99, 104, "#fff5af9c");
    oval(c, 682, 99, 48, 48, "#fffbdc");
    oval(c, 682, 99, 57, 57, null, "#fffbdc65", 1.5);
    for (const [x, y, size] of [[184,68,4],[245,149,3],[377,44,3],[550,107,4],[845,52,4],[904,114,2],[360,201,3]]) {
      star(c, x, y, size, "#ffffffb0");
    }
    cloud(c, 32, 126, .98, .75, .88);
    cloud(c, 400, 104, .53, .36, .77);
    cloud(c, 582, 170, .91, .74, .88);
    cloud(c, 901, 119, 1.07, .85, .95);
    cloud(c, 223, 191, .78, .68, .91);
    windmillIsland(c, 449, 192, .46, -.28, .48);
    cloud(c, 401, 217, .41, .34, .87);
    cloud(c, 684, 237, .76, .51, .87);
    windmillIsland(c, 809, 199, .79, .65, .82);
    windmillIsland(c, 97, 220, 1.11, -.59, .94);
    cloud(c, 13, 255, .81, .48, .96);
    cloud(c, 929, 234, .73, .5, .96);
    balloon(c, 284, 96);
    paint(c, "M522 80q7-1 10 4 2-7 9-9M548 69q5-1 7 2 2-4 6-5M565 85q4-1 6 3 2-5 6-6", null, "#fffdf3", 2);
    // 云海留在操作区域下方，缺口内没有地板。
    for (const [x, y, size] of [[255,303,.44],[554,288,.45],[687,333,.33],[38,346,.39],
      [293,440,.86],[607,393,.5],[826,447,1.11],[455,463,.89],[659,511,1.29],
      [76,509,1.2],[266,553,1.67],[495,564,1.56],[902,550,1.28]]) {
      cloud(c, x, y, size, size * .85, .9);
    }
  }

  function platform(c, span, index) {
    c.save();
    c.translate(span.left, span.top);
    c.scale((span.right - span.left) / 240, 1);
    const middle = index === 1;
    const outline = [
      "M0 3H240V32L227 58 218 59 209 102 181 126 168 191H0Z",
      "M0 3H240V30L219 52 193 58 177 79 144 85 119 104 94 87 67 83 50 68 24 61 0 30Z",
      "M0 3H240V191H61L45 125 28 93 23 63 12 58 0 29Z"
    ][index];
    const cliff = new Path2D(outline);
    c.save();
    c.clip(cliff);
    paint(c, cliff, gradient(c, 2, middle ? 115 : 148, "#6a5295", "#463d7c", "#292859"));
    for (let i = 0; i < 8; i++) {
      const h = 35 + (i * 47 + index * 71) % 91;
      c.save();
      c.translate(30 * i, 12);
      paint(c, `M0 0H30L8 ${h}Z`, i % 3 ? "#3029656e" : "#837bb746");
      paint(c, `M0 0H9L8 ${h}Z`, "#a397ed26");
      const y = 15 + (17 * i + 5 * index) % 37;
      box(c, 3, y, 9 + i % 4 * 3, 4, 2, "#ffb88e48");
      if (i % 3 === 1) box(c, 15, y + 8, 9, 4, 2, "#ffb88e32");
      c.restore();
    }
    paint(c, "M0 11H240V30L209 24 193 31 170 23 129 29 94 22 69 29 22 24 0 32Z", "#28256181");
    c.restore();
    if (middle) {
      paint(c, "M39 72l21 9-7 17ZM161 94l15-8-9 17ZM212 66l12-5-10 16Z", "#564481");
      paint(c, "M39 72l10 4 4 22ZM161 94l6 9 2-13Z", "#7766aa");
    }

    // 垂藤、花簇和亮边的位置均相对于平台；不向断崖外延长顶面。
    const vines = [[34,90,103,180,210],[30,67,149,162,212],[24,62,136,150,219]];
    for (const x of vines[index]) {
      c.save();
      c.translate(x, 13);
      c.scale(1, .55 + x % 9 / 11);
      paint(c, "M0 0V38M0 11L-6 5M0 22L6 15", null, "#ff9c72", 1.4);
      paint(c, "M0 13L-8 5-6 13 0 18M0 21L8 12 6 22 0 26M0 30L-5 25-3 34 0 41 3 30Z", "#f99872");
      c.restore();
    }
    const grass = [[10,22,87,94,110,182,201,215,227],[9,24,42,64,70,163,179,198,214,228],[10,26,35,108,122,134,211,225]];
    for (const x of grass[index]) {
      c.save();
      c.translate(x, 2);
      c.scale(1, .5 + x % 7 / 9);
      paint(c, "M-8 0L-11-10-4-5-3-18 1-6 8-14 6-4 11-6 8 0Z", "#ffe47e");
      paint(c, "M-4 0L-7-8 0-3 4-10 3 0Z", "#fff7b4");
      c.restore();
    }
    const flowers = [[16,92,104,194,219],[18,34,61,172,204,220],[20,112,126,219,230]];
    for (const x of flowers[index]) {
      const y = -9 - x % 10;
      paint(c, `M${x} 1v${y}`, null, "#ee9269", 1.7);
      oval(c, x, y, 3.7, 3.9, "#ff6896");
      oval(c, x - 1, y - 1, 1.5, 1.3, "#ffb6ba");
    }
    box(c, 0, 1, 240, 17, [0,0,6,6], "#ed885e");
    box(c, 0, 0, 240, 10, [0,0,4,4], gradient(c, 0, 10, "#fff8b4", "#ffda72"));
    box(c, 0, 0, 240, 3, 0, "#fffde3");
    for (const x of [12,49,75,121,139,186,212]) {
      box(c, x, 5, 4 + x % 13, 2, 1, "#fff4ac");
    }
    c.restore();
  }

  function foliage(c, level) {
    for (const sign of [1, -1]) {
      c.save();
      c.translate(sign === 1 ? 0 : level.width, level.height + 10);
      c.scale(sign, 1);
      for (const [x, h, tilt] of [[2,67,.35],[31,50,.97],[70,46,-.4],[96,36,.55],[111,60,.28],[143,43,-.6],[156,32,1],[185,57,.75],[189,40,-.25],[208,33,.6]]) {
        c.save();
        c.translate(x, 0);
        c.rotate(tilt);
        paint(c, `M0 7Q-26 -20 0 ${-h}Q28 -19 0 7`, "#242351");
        c.restore();
      }
      c.restore();
    }
  }

  // 只缓存固定地形和天空。切换显示倍率时重新光栅化，重开可复用。
  let backdrop;
  function drawBackground(c, level) {
    const transform = c.getTransform();
    const scale = Math.min(3, Math.max(1, Math.ceil(Math.hypot(transform.a, transform.b))));
    if (!backdrop || backdrop.level !== level || backdrop.scale !== scale) {
      const canvas = document.createElement("canvas");
      canvas.width = level.width * scale;
      canvas.height = level.height * scale;
      const layer = canvas.getContext("2d");
      layer.scale(scale, scale);
      layer.lineCap = layer.lineJoin = "round";
      sky(layer, level);
      level.platforms.forEach((span, index) => platform(layer, span, index));
      foliage(layer, level);
      backdrop = { canvas, level, scale };
    }
    c.drawImage(backdrop.canvas, 0, 0, level.width, level.height);
  }

  function chip(c, x, y, w, h, hud = false) {
    c.save();
    c.translate(x, y);
    c.scale(w / 20, h / 20);
    if (!hud) {
      glow(c, 0, 0, 28, "#ffc529ed");
      star(c, -10, -11, 4, "#fffef1");
      star(c, 12, -6, 2.8, "#fffef1");
    }
    c.rotate(Math.PI / 4);
    for (let i = 0; i < 4; i++) {
      const pins = "M-3-5V-9M0-5V-9M3-5V-9";
      paint(c, pins, null, "#c25c19", 2.5);
      paint(c, pins, null, "#ffed91", 1.5);
      c.rotate(Math.PI / 2);
    }
    box(c, -7, -7, 14, 14, 2, gradient(c, -7, 7, "#fff892", "#ffd12c"), "#ae521b", 1.6);
    box(c, -4.6, -4.6, 9.2, 9.2, 1.1, "#ff841c");
    box(c, -2.6, -2.6, 5.2, 5.2, .6, "#fffde5");
    c.restore();
  }

  function home(c, color) {
    paint(c, "M-7 0L0-7 7 0V6H2V1H-2V6H-7Z", color);
  }

  function beacon(c, area, lit) {
    c.save();
    c.translate((area.left + area.right) / 2, area.bottom);
    c.scale((area.right - area.left) / 52, (area.bottom - area.top) / 80);
    const trim = lit ? shell : "#36ddd9";
    const metal = gradient(c, -42, -5, shell, "#d8eff7", "#89a7c8");
    if (lit) {
      glow(c, 0, -54, 119, "#04fff9");
      box(c, -15, -340, 30, 321, 0, gradient(c, -340, -19, "#35fffa00", "#42fffab0", shell));
      box(c, -5, -294, 10, 248, 0, gradient(c, -294, -70, "#ffffff00", shell));
      for (const [x, y] of [[23,-146],[-13,-184],[-31,-105],[29,-81],[-26,-49],[37,-122],[9,-101]]) {
        star(c, x, y, 5, shell);
      }
    }
    box(c, -15, -41, 30, 38, 5, "#20345c", ink, 1.5);
    box(c, -7, -40, 14, 33, 1, lit ? aqua : "#2c6090");
    box(c, -3, -40, 6, 33, 1, lit ? shell : "#3882a0");
    for (const sign of [-1, 1]) {
      c.save();
      c.scale(sign, 1);
      paint(c, "M9-6V-29L19-42V-15L23-12V-6Z", metal, ink, 1.7);
      box(c, 12, -25, 4, 15, 2, "#314a69");
      box(c, 13, -23, 2, 11, 1, trim);
      c.restore();
    }
    box(c, -26, -9, 52, 9, 3, "#172946");
    box(c, -23, -8, 46, 3, 1.5, lit ? aqua : "#77acc8");
    if (lit) glow(c, 0, -60, 51, aqua);
    c.translate(0, -60);
    paint(c, "M0-19L19 0 0 19-19 0Z", lit ? aqua : "#185175", ink, 2);
    paint(c, "M0-16L16 0 0 16-16 0Z", lit ? shell : "#20395d", trim, 2);
    home(c, lit ? "#00a8bd" : aqua);
    c.restore();
  }

  function robot(c, player, size) {
    const { x, y, vx, vy, grounded } = player;
    c.save();
    c.translate(x, y);
    c.scale((vx < 0 ? -1 : 1) * size.width / 24, size.height / 32);
    // 步态只取决于当前角色数据，暂停或多次绘制同一帧不会改变姿势。
    const stride = grounded && vx ? Math.sin(x / 5) : 0;
    const enamel = gradient(c, -25, -12, "#ffffff", "#e5f5ff", "#a4c7df");
    if (grounded) oval(c, 0, 0, 13, 2, "#3a2e6259");
    for (const side of [-1, 1]) {
      const footX = side * (4.7 + stride * 1.4);
      const lift = grounded ? Math.max(0, stride * side) * 2 : (side > 0 ? 2 : 0);
      paint(c, `M${side * 3}-7L${footX} ${-2 - lift}`, null, ink, 3.4);
      box(c, footX - 3.2, -4 - lift, 7, 3.5, 1.6, "#d4effd", ink, 1.1);
      const armY = grounded ? -9 + side * stride * 2 : (vy > 0 ? -15 : -12);
      box(c, side * 9.2 - 2, armY - 3, 4, 6.8, 2, shell, ink, 1.1);
    }
    box(c, -6.8, -15, 13.6, 10.5, 3.5, shell, ink, 1.2);
    box(c, -3, -12, 7, 6, 1.6, "#173451");
    paint(c, "M-1-7.5v-3l3 3v-3", null, aqua);
    c.translate(0, Math.abs(stride) * .6);
    paint(c, "M-4-24L-6-30", null, ink, 1.4);
    oval(c, -6, -30, 1.7, 1.7, aqua, "#225478", .9);
    box(c, -10.8, -27, 21.6, 14.5, 5.8, enamel, ink, 1.2);
    box(c, -11.5, -22, 3.5, 6, 1.5, aqua, "#275579", 1);
    box(c, -7.6, -25, 17.5, 10.8, 4.8, "#081b34");
    for (const eye of [-2.8, 5]) {
      glow(c, eye, -19.6, 5, "#50fffa61");
      box(c, eye - 1.15, -22.2, 2.3, 5.3, 1.15, aqua);
    }
    paint(c, "M-7-25Q-5-27 2-26", null, shell);
    c.restore();
  }

  function label(c, text, x, y, size, color = shell) {
    c.fillStyle = color;
    c.font = `bold ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif`;
    c.fillText(text, x, y + 1);
  }

  function key(c, text, x, y, width = 24) {
    box(c, x - width / 2, y - 11, width, 23, 5, "#90abc9");
    box(c, x - width / 2, y - 11, width, 20.5, 5, "#f1faff");
    if (text === "←" || text === "→") {
      c.save();
      c.translate(x, y - 1);
      if (text === "←") c.scale(-1, 1);
      paint(c, "M-6 0H6M2-4L6 0 2 4", null, ink, 1.8);
      c.restore();
    } else {
      label(c, text, x, y - 1, text === "空格" ? 13 : 15, ink);
    }
  }

  function panel(c, x, y, w, h, r) {
    box(c, x, y + 2, w, h, r, "#1c265a32");
    box(c, x, y, w, h, r, "#0a1c3ceb", "#ddffff62");
  }

  // 仅缓存操作栏的排版方向。重开会创建新的场景对象，不沿用上一局的布局。
  const controlsOnRight = new WeakMap();
  function controlsX(state, player, level, halfWidth, top) {
    const center = level.width / 2;
    const gap = 8;
    // 在离操作栏还有一个身位时开始让位，重开后随角色位置自动归中。
    const distance = top - gap - player.y;
    if (distance >= level.player.height) return center;
    const t = 1 - Math.max(0, distance) / level.player.height;
    const clearance = halfWidth + level.player.width / 2 + gap;
    // 落到中线附近时沿用来侧，避免空中折返使操作栏突然换边。
    if (!controlsOnRight.has(state) || Math.abs(player.x - center) > level.player.width * 2) {
      controlsOnRight.set(state, player.x < center);
    }
    const offset = controlsOnRight.get(state)
      ? Math.max(0, player.x + clearance - center)
      : Math.min(0, player.x - clearance - center);
    return center + Math.round(offset * t * t * (3 - 2 * t));
  }

  function hud(c, state, player, level) {
    c.textAlign = "center";
    c.textBaseline = "middle";
    panel(c, 22, 20, 142, 44, 22);
    chip(c, 48, 42, 21, 21, true);
    label(c, `芯片 ${state.count}/${level.chips.length}`, 106, 42, 18);

    // ← → 移动　空格 跳跃　R 重开
    const center = level.width / 2;
    const barY = level.height - 39;
    const halfWidth = 168, halfHeight = 22;
    c.save();
    c.translate(controlsX(state, player, level, halfWidth, barY - halfHeight), barY);
    panel(c, -halfWidth, -halfHeight, halfWidth * 2, halfHeight * 2, halfHeight);
    key(c, "←", -137, 0);
    key(c, "→", -109, 0);
    label(c, "移动", -73, 0, 15);
    paint(c, "M-42-8V8M68-8V8", null, "#ffffff42");
    key(c, "空格", -4, 0, 44);
    label(c, "跳跃", 42, 0, 15);
    key(c, "R", 96, 0);
    label(c, "重开", 132, 0, 15);
    c.restore();

    if (state.won) {
      c.save();
      c.translate(center, 182);
      panel(c, -130, -60, 260, 124, 24);
      box(c, -126, -56, 252, 116, 20, null, "#50fffa70");
      label(c, "到家了！", 6, -10, 32);
      key(c, "R", -39, 32);
      label(c, "再玩一次", 14, 32, 17);
      star(c, -91, -11, 9, "#ffe38c");
      star(c, 92, -11, 9, "#ffe38c");
      c.translate(0, -59);
      paint(c, "M0-23L23 0 0 23-23 0Z", "#143458", aqua, 2.5);
      c.scale(1.35, 1.35);
      home(c, aqua);
      c.restore();
    } else if (state.hint) {
      const x = (level.beacon.left + level.beacon.right) / 2;
      const y = level.beacon.top - 100;
      const width = state.count === level.chips.length ? 104 : 136;
      panel(c, x - width / 2, y - 18, width, 36, 18);
      label(c, state.hint, x, y, 16);
      paint(c, `M${x - 7} ${y + 24}l7 7 7-7`, null, ink, 3);
    }
  }

  function draw(ctx, state, player, level) {
    ctx.save();
    try {
      ctx.clearRect(0, 0, level.width, level.height);
      ctx.lineCap = ctx.lineJoin = "round";
      drawBackground(ctx, level);
      level.chips.forEach(({ x, y }, i) => {
        if (!state.picked[i]) chip(ctx, x, y, level.chip.width, level.chip.height);
      });
      beacon(ctx, level.beacon, state.won);
      robot(ctx, player, level.player);
      hud(ctx, state, player, level);
    } finally {
      ctx.restore();
    }
  }

  window.Bridge.registerScene({ init, update, reset, draw });
})();
