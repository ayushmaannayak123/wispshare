import { Routes, Route } from "react-router-dom";
import Home from "./pages/Home.jsx";
import Room from "./pages/Room.jsx";

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/room/:roomId" element={<Room />} />
      <Route
        path="*"
        element={
          <div className="page-center">
            <p className="mono">404 — that link doesn't lead anywhere.</p>
          </div>
        }
      />
    </Routes>
  );
}
