import { useState } from "react";
import { Eye, EyeOff, ShieldCheck, X } from "lucide-react";
import { PROVIDERS, loadConfig, saveConfig } from "@/aiConfig";

const initial = () => loadConfig() || { provider: "gemini", apiKey: "", model: PROVIDERS.gemini.model, base: PROVIDERS.gemini.base };

export default function ApiKeyModal({ onClose, onSaved }) {
  const [cfg, setCfg] = useState(initial);
  const [show, setShow] = useState(false);
  const [err, setErr] = useState("");
  const p = PROVIDERS[cfg.provider];
  const set = (k, v) => setCfg((c) => ({ ...c, [k]: v }));
  const pick = (provider) => setCfg((c) => ({ ...c, provider, model: PROVIDERS[provider].model, base: PROVIDERS[provider].base }));

  const save = (e) => {
    e.preventDefault();
    const clean = { ...cfg, apiKey: cfg.apiKey.trim(), model: cfg.model.trim(), base: cfg.base.trim() };
    if (!clean.apiKey) return setErr("API Key wajib diisi.");
    if (!clean.model) return setErr("Nama model wajib diisi.");
    if (!/^https?:\/\//.test(clean.base)) return setErr("Base URL harus diawali http:// atau https://");
    saveConfig(clean);
    onSaved(clean);
  };

  return (
    <div className="modal-back" data-testid="api-key-modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={save}>
        <button type="button" className="modal-x" aria-label="Tutup" data-testid="api-key-close-btn" onClick={onClose}><X size={18} /></button>
        <h2>Pengaturan API Key (Mode Online)</h2>
        <p className="meta">Masukkan API Key pribadi Anda. Data disimpan aman di browser Anda (localStorage) &amp; tidak dikirim ke server kami.</p>

        <label htmlFor="ai-provider">Penyedia AI (Provider)</label>
        <select id="ai-provider" value={cfg.provider} data-testid="api-provider-select" onChange={(e) => pick(e.target.value)}>
          {Object.entries(PROVIDERS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>

        <label htmlFor="ai-key">API Key</label>
        <div className="pw">
          <input id="ai-key" type={show ? "text" : "password"} value={cfg.apiKey} autoComplete="off" placeholder="Tempel API Key Anda"
            data-testid="api-key-input" onChange={(e) => set("apiKey", e.target.value)} />
          <button type="button" aria-label="Tampilkan API Key" data-testid="api-key-toggle-visibility" onClick={() => setShow((s) => !s)}>
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
        <small className="help" data-testid="api-key-help">
          {p.link ? <a href={p.link} target="_blank" rel="noreferrer">{p.help}</a> : p.help}
        </small>

        <label htmlFor="ai-model">Nama Model AI</label>
        <input id="ai-model" type="text" value={cfg.model} placeholder="mis. gpt-4o-mini" data-testid="api-model-input" onChange={(e) => set("model", e.target.value)} />

        <label htmlFor="ai-base">Base URL (Opsional)</label>
        <input id="ai-base" type="text" value={cfg.base} placeholder="https://..." data-testid="api-base-input" onChange={(e) => set("base", e.target.value)} />

        <div className="safe" data-testid="api-key-safety-info">
          <ShieldCheck size={18} />
          <span><b>Aman:</b> Seluruh pemrosesan berjalan langsung dari browser Anda (Client-Side) menggunakan kuota API Key Anda sendiri tanpa memotong kredit aplikasi.</span>
        </div>
        {err && <p className="err" data-testid="api-key-error">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="outline" data-testid="api-key-cancel-btn" onClick={onClose}>Batal</button>
          <button type="submit" className="primary" data-testid="api-key-save-btn">Simpan Konfigurasi</button>
        </div>
      </form>
    </div>
  );
}
