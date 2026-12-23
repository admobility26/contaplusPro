import { createRoot } from "react-dom/client";
import FinanceSecureApp from "./components/FinanzasApp";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("No se encontró la ventana de ContaPlus Pro.");
createRoot(root).render(<FinanceSecureApp />);
