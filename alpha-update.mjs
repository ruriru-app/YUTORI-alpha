export function checkForAppUpdate(registration, serviceWorkers = globalThis.navigator?.serviceWorker, timeoutMs = 20000) {
  if (!registration || !serviceWorkers) return Promise.resolve();

  const current = serviceWorkers.controller;
  return new Promise((resolve, reject) => {
    let worker;
    let checked = false;
    let finished = false;
    const timer = setTimeout(() => finish(Error("最新版の準備が時間内に完了しませんでした。")), timeoutMs);

    function finish(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      registration.removeEventListener("updatefound", watch);
      serviceWorkers.removeEventListener("controllerchange", check);
      worker?.removeEventListener("statechange", check);
      if (error) reject(error);
      else resolve();
    }

    function check() {
      if (finished || !checked) return;
      const controller = serviceWorkers.controller;
      if (controller && controller !== current) {
        follow(controller);
        if (controller.state === "activated") return finish();
      }
      if (!worker) finish();
      else if (worker.state === "redundant") finish(Error("最新版を準備できませんでした。"));
    }

    function follow(next) {
      if (!next || next === worker) return;
      worker?.removeEventListener("statechange", check);
      worker = next;
      worker.addEventListener("statechange", check);
    }

    function watch() {
      follow(registration.installing ?? registration.waiting);
    }

    registration.addEventListener("updatefound", watch);
    serviceWorkers.addEventListener("controllerchange", check);
    watch();
    Promise.resolve().then(() => registration.update()).then(() => {
      if (finished) return;
      watch();
      checked = true;
      check();
    }, finish);
  });
}
