(() => {
  "use strict";

  const { level, motion, scene } = window.Bridge;
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const dt = level.stepSeconds;
  // 时间戳换算成秒后，在整步边界容许 1 纳秒的浮点尾差。
  const clockTolerance = 1e-9;
  let player = motion.create(level);
  let world = scene.init(level);
  let previousTime = null;
  let lag = 0;
  let paused = document.hidden;

  // 画布分辨率只影响显示，所有模块始终使用同一套逻辑坐标。
  function resizeCanvas() {
    const ratio = canvas.clientWidth * window.devicePixelRatio / level.width;
    const scale = Math.min(3, Math.max(1, Math.ceil(ratio)));
    canvas.width = level.width * scale;
    canvas.height = level.height * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }

  const keys = { left: false, right: false, jumpPressed: false, restartPressed: false };
  // 每根手指独立跟踪。按住方向键时，另一根手指仍可以点按跳跃。
  const held = new Map();
  for (const button of document.querySelectorAll("#pad button")) {
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      const action = button.dataset.action;
      if (action === "jump") keys.jumpPressed = true;
      else held.set(event.pointerId, action);
    });
    button.addEventListener("lostpointercapture", (event) => held.delete(event.pointerId));
  }
  let spaceDown = false;
  let rDown = false;

  function handleKey(event) {
    const down = event.type === "keydown";
    if (down && (event.ctrlKey || event.metaKey || event.altKey)) return;
    switch (event.code) {
      case "ArrowLeft":
        keys.left = down;
        break;
      case "ArrowRight":
        keys.right = down;
        break;
      case "ArrowUp":
      case "ArrowDown":
        break;
      case "Space":
        if (down && !spaceDown && !event.repeat) keys.jumpPressed = true;
        spaceDown = down;
        break;
      case "KeyR":
        if (down && !rDown && !event.repeat) keys.restartPressed = true;
        rDown = down;
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function setPaused(value) {
    paused = value;
    held.clear();
    keys.left = keys.right = keys.jumpPressed = keys.restartPressed = false;
    spaceDown = rDown = false;
    previousTime = null;
    lag = 0;
  }

  window.addEventListener("keydown", handleKey);
  window.addEventListener("keyup", handleKey);
  window.addEventListener("blur", () => setPaused(true));
  window.addEventListener("focus", () => setPaused(document.hidden));
  document.addEventListener("visibilitychange", () => {
    setPaused(document.hidden || !document.hasFocus());
  });

  function restart() {
    player = motion.create(level);
    world = scene.reset(world, level);
    // 清除待消费的短按，保留按住标记，防止跨局连跳。
    keys.jumpPressed = keys.restartPressed = false;
    lag = 0;
  }

  function advance(elapsed) {
    if (keys.restartPressed) {
      restart();
      return;
    }
    if (world.won) {
      keys.jumpPressed = false;
      return;
    }

    lag += Math.min(elapsed, 0.1);
    while (lag + clockTolerance >= dt) {
      lag = Math.max(0, lag - dt);
      let { left, right, jumpPressed } = keys;
      for (const action of held.values()) {
        if (action === "left") left = true;
        if (action === "right") right = true;
      }
      keys.jumpPressed = false;
      player = motion.step(player, { left, right, jumpPressed }, dt, level);
      if (player.y - level.player.height >= level.height) {
        restart();
        return;
      }
      world = scene.update(world, player, dt, level);
      if (world.won) {
        player = { ...player, vx: 0, vy: 0 };
        lag = 0;
        return;
      }
    }
  }

  function frame(time) {
    if (!paused) {
      advance(previousTime === null ? 0 : (time - previousTime) / 1000);
      previousTime = time;
    }
    scene.draw(ctx, world, player, level);
    requestAnimationFrame(frame);
  }

  document.querySelector("#restart").addEventListener("click", () => {
    keys.restartPressed = true;
  });
  const fullscreen = document.querySelector("#fullscreen");
  if (document.fullscreenEnabled) {
    fullscreen.hidden = false;
    fullscreen.addEventListener("click", async () => {
      try {
        const hasPad = document.querySelector("#pad").offsetHeight > 0;
        await (hasPad ? document.documentElement : canvas).requestFullscreen();
      } catch {
        // 浏览器限制全屏时仍可在原画面继续游戏。
        fullscreen.hidden = true;
      }
    });
  }
  window.addEventListener("resize", resizeCanvas);
  document.addEventListener("fullscreenchange", resizeCanvas);

  resizeCanvas();
  scene.draw(ctx, world, player, level);
  requestAnimationFrame(frame);
})();
