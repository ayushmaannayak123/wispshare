import { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Link, useLocation } from "react-router-dom";
import Home from "./pages/Home.jsx";
import Privacy from "./pages/Privacy.jsx";
import WakeBanner from "./components/WakeBanner.jsx";
import { trackPageview } from "./analytics.js";

// The room page carries the editor, Yjs and crypto code, so it loads on demand
// and the home page stays light.
const Room = lazy(() => import("./pages/Room.jsx"));

function Loading() {
  return (
    <div className="page-center">
      <p className="mono small muted">
        <span className="pulse-dot" /> Loading…
      </p>
    </div>
  );
}

export default function App() {
  const location = useLocation();

  useEffect(() => {
    trackPageview(location.pathname);
  }, [location.pathname]);

  return (
    <>
      <WakeBanner />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route
          path="/room/:roomId"
          element={
            <Suspense fallback={<Loading />}>
              <Room />
            </Suspense>
          }
        />
        <Route path="/privacy" element={<Privacy />} />
        <Route
          path="*"
          element={
            <div className="page-center">
              <div className="hero">
                <p className="mono">404: that link doesn't lead anywhere.</p>
                <Link className="btn-secondary" to="/">
                  Go home
                </Link>
              </div>
            </div>
          }
        />
      </Routes>
    </>
  );
}
