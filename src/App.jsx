import { useState, useEffect } from "react";
import Landing from "./Landing";
import RealDashboard from "./RealDashboard";
import DevPortal from "./DevPortal";
import DocsPage from "./DocsPage";
import PricingPage from "./PricingPage";
import ResetPasswordPage from "./ResetPasswordPage";
import AgentProfilePage from "./AgentProfilePage";
import InfoPage, { INFO_LINKS } from "./InfoPages";

// Hosting serves the app for every address, so the app says when there is nothing there.
function NotFound() {
  useEffect(() => {
    document.title = "Page not found — AIVIL";
    const robots = document.querySelector('meta[name="robots"]');
    if (robots) robots.content = "noindex";
  }, []);
  const link = { color: "#c9a84c", padding: 12, display: "inline-block" };
  return (
    <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: 20, background: "#04060c", color: "#dde4f0", fontFamily: "system-ui,sans-serif" }}>
      <h1 style={{ color: "#c9a84c", fontWeight: 500, marginBottom: 12 }}>Page not found</h1>
      <p>There is nothing at this address.</p>
      <p><a href="/" style={link}>Home</a><a href="/docs" style={link}>Docs</a></p>
    </main>
  );
}

const getPage = () => {
  const path = window.location.pathname;
  if (path === "/app" || path === "/app/") return "dashboard";
  if (path === "/signup" || path === "/signup/") return "signup";
  if (path === "/docs" || path === "/docs/") return "docs";
  if (path === "/pricing" || path === "/pricing/") return "pricing";
  if (path === "/reset-password" || path === "/reset-password/") return "reset-password";
  if (path.startsWith("/agent/")) return "agent";
  const info = INFO_LINKS.find(([href]) => path === href || path === `${href}/`);
  if (info) return info[0].slice(1);
  return path === "/" || path === "/index.html" ? "landing" : "not-found";
};

export default function App() {
  const [page, setPage] = useState(getPage);

  useEffect(() => {
    // The dashboard and sign-up are loaded afresh, so that nothing loaded on a
    // public page is still running where keys and passwords are typed.
    window.goToApp = () => window.location.assign("/app");
    window.goToHome = () => { window.history.pushState({}, "", "/"); setPage("landing"); window.scrollTo(0, 0); };
    window.goToSignup = () => window.location.assign("/signup#register");
    window.goToDocs = () => { window.history.pushState({}, "", "/docs"); setPage("docs"); window.scrollTo(0, 0); };
    window.goToPricing = () => { window.history.pushState({}, "", "/pricing"); setPage("pricing"); window.scrollTo(0, 0); };
    const handlePop = () => setPage(getPage());
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, []);
  
if (page === "dashboard") return <RealDashboard />;
if (page === "signup") return <DevPortal />;
if (page === "docs") return <DocsPage />;
if (page === "pricing") return <PricingPage />;
if (page === "reset-password") return <ResetPasswordPage />;
if (page === "agent") return <AgentProfilePage />;
if (page === "not-found") return <NotFound />;
if (INFO_LINKS.some(([href]) => href === `/${page}`)) return <InfoPage page={page} />;
return <Landing />;
}
