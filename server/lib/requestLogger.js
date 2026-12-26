// One line per API request in the Render logs: method, path, status, time.
// Query strings are dropped on purpose because download links carry access tokens.
export function requestLogger(req, res, next) {
  if (req.path === "/api/health") return next();
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(`${req.method} ${req.originalUrl.split("?")[0]} ${res.statusCode} ${ms.toFixed(0)}ms`);
  });
  next();
}
