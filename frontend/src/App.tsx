import { BrowserRouter, Routes, Route } from "react-router-dom";
import Layout from "./components/Layout";
import Dashboard from "./pages/Dashboard";
import Accounts from "./pages/Accounts";
import ExpenseLog from "./pages/ExpenseLog";
import Reports from "./pages/Reports";
import Statements from "./pages/Statements";
import Budgets from "./pages/Budgets";
import Investments from "./pages/Investments";
import Loans from "./pages/Loans";

export default function App() {
  return (
    <BrowserRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/accounts" element={<Accounts />} />
          <Route path="/expenses" element={<ExpenseLog />} />
          <Route path="/budgets" element={<Budgets />} />
          <Route path="/investments" element={<Investments />} />
          <Route path="/loans" element={<Loans />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/statements" element={<Statements />} />
          <Route path="*" element={(
            <div className="empty">
              <h2 style={{ marginTop: 0 }}>Page not found</h2>
              <p className="muted">That page doesn’t exist in Expenso.</p>
              <a className="btn primary" href="/">Go to Dashboard</a>
            </div>
          )} />
        </Routes>
      </Layout>
    </BrowserRouter>
  );
}
