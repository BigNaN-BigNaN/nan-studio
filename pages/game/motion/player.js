(() => {
  "use strict";

  const epsilon = 1e-9; // 水平移动累积的浮点尾差不算支撑。

  function create(level) {
    const { x, y } = level.spawn;
    return { x, y, vx: 0, vy: 0, grounded: true };
  }

  function supportingPlatform(x, fromY, toY, level) {
    // 对齐 scene/scene.js 中 robot 的静止脚位。步态只影响绘制，身体全宽仍用于限位和触碰。
    const footOffset = level.player.width * (4.7 / 24);
    return level.platforms.find(({ left, right, top }) =>
      fromY <= top && top <= toY &&
      x > left - footOffset + epsilon && x < right + footOffset - epsilon
    );
  }

  function step(state, input, dt, level) {
    const { moveSpeed, jumpSpeed, gravity } = level.physics;
    const halfWidth = level.player.width / 2;
    const maxX = level.width - halfWidth;
    const direction = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let vx = direction * moveSpeed;
    let x = state.x + vx * dt;

    // 保持整数坐标处的限位、芯片和信标接触精确。
    const nearestPixel = Math.round(x);
    if (vx !== 0 && Math.abs(x - nearestPixel) < epsilon) x = nearestPixel;
    if (x <= halfWidth) {
      x = halfWidth;
      vx = Math.max(0, vx);
    } else if (x >= maxX) {
      x = maxX;
      vx = Math.min(0, vx);
    }

    // 起跳检查步初的支撑，空中按下不保留。
    const jump = state.grounded && input.jumpPressed &&
      supportingPlatform(state.x, state.y, state.y, level);
    const initialVy = jump ? -jumpSpeed : state.vy;
    const vy = initialVy + gravity * dt;
    const y = state.y + (initialVy + vy) * 0.5 * dt;

    // 落地和站立都检查移动后的脚位，走出支撑的当步开始下落。
    const ground = vy > 0 && supportingPlatform(x, state.y, y, level);
    if (ground) return { x, y: ground.top, vx, vy: 0, grounded: true };
    return { x, y, vx, vy, grounded: false };
  }

  window.Bridge.registerMotion({ create, step });
})();
