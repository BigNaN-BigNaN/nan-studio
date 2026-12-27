// 《寻找回家的路》首关 · 断桥。作为普通脚本先于 motion 和 scene 加载。
(() => {
  "use strict";

  const Bridge = window.Bridge || (window.Bridge = {});

  // 只冻结关卡数据树。Bridge 仍可挂载模块，每局状态另行创建。
  function freezeTree(value) {
    if (value !== null && typeof value === "object") {
      for (const child of Object.values(value)) freezeTree(child);
      Object.freeze(value);
    }
    return value;
  }

  const level = freezeTree({
    width: 960,
    height: 540,
    stepSeconds: 1 / 120,
    spawn: { x: 64, y: 400 }, // 脚底中心，+x 向右，+y 向下
    player: { width: 24, height: 32 },
    physics: { moveSpeed: 260, jumpSpeed: 600, gravity: 1600 }, // 起跳 vy = -jumpSpeed
    platforms: [
      { left: 0, right: 260, top: 400 },
      { left: 340, right: 580, top: 360 },
      { left: 690, right: 960, top: 400 }
    ],
    chip: { width: 20, height: 20 },
    chips: [ // 中心坐标，数组下标也是拾取标记的下标
      { x: 160, y: 384 },
      { x: 455, y: 344 },
      { x: 770, y: 384 }
    ],
    beacon: { left: 860, right: 912, top: 320, bottom: 400 }
  });

  /**
   * @typedef {typeof level} Level
   * @typedef {{x:number, y:number, vx:number, vy:number, grounded:boolean}} Player
   * @typedef {{left:boolean, right:boolean, jumpPressed:boolean}} Input
   * @typedef {{picked:boolean[], count:number, won:boolean, hint:string}} SceneState
   *
   * @typedef {Object} Motion
   * @property {(level:Level) => Player} create
   * @property {(state:Player, input:Input, dt:number, level:Level) => Player} step
   *
   * @typedef {Object} Scene
   * @property {(level:Level) => SceneState} init
   * @property {(state:SceneState, player:Player, dt:number, level:Level) => SceneState} update
   * @property {(state:SceneState, level:Level) => SceneState} reset
   * @property {(ctx:CanvasRenderingContext2D, state:SceneState, player:Player, level:Level) => void} draw
   */

  function publish(name, value) {
    Object.defineProperty(Bridge, name, {
      value, enumerable: true, writable: false, configurable: false
    });
  }

  // 两个模块独立注册。先校验全部入口，避免发布一半的接口。
  function register(name, api, methods) {
    const exported = {};
    for (const method of methods) {
      if (!api || typeof api[method] !== "function") {
        throw new TypeError(`Bridge.${name}.${method} 必须是函数`);
      }
      exported[method] = api[method];
    }
    publish(name, Object.freeze(exported));
  }

  publish("level", level);
  /** @param {Motion} api */
  function registerMotion(api) {
    register("motion", api, ["create", "step"]);
  }
  /** @param {Scene} api */
  function registerScene(api) {
    register("scene", api, ["init", "update", "reset", "draw"]);
  }
  publish("registerMotion", registerMotion);
  publish("registerScene", registerScene);
})();
