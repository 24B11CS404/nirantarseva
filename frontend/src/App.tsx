import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "./db";
import { flushOutbox, queueSubmission } from "./sync";
import { EMPTY_FORM_DATA, type IncomeCertificateFormData } from "./types";

const INCOME_SOURCES = [
  "Salaried",
  "Agriculture",
  "Business",
  "Self-Employed",
  "Daily Wage",
  "Other",
];

const PURPOSES = [
  "Scholarship",
  "Fee Reimbursement",
  "Ration Card",
  "Government Scheme",
  "Other",
];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function App() {
  const [form, setForm] = useState<IncomeCertificateFormData>(EMPTY_FORM_DATA);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const outboxItems = useLiveQuery(
    () => db.outbox.orderBy("createdAt").reverse().toArray(),
    []
  );

  // Restore autosaved draft from IndexedDB and trigger sync on app open.
  useEffect(() => {
    let active = true;

    db.drafts
      .get("current")
      .then((record) => {
        if (!active) return;
        if (record) {
          setForm(record.data);
          setLastSavedAt(record.updatedAt);
        }
      })
      .finally(() => {
        if (active) setDraftLoaded(true);
      });

    void flushOutbox();

    const handleOnline = () => {
      setIsOnline(true);
      void flushOutbox();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      active = false;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const updateField = (
    event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value } = event.target;
    const next = { ...form, [name]: value };
    setForm(next);
    setFormError(null);

    if (!draftLoaded) return;

    const updatedAt = new Date().toISOString();
    setLastSavedAt(updatedAt);
    void db.drafts.put({
      id: "current",
      data: next,
      updatedAt,
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    const annualIncome = Number(form.annual_income);
    if (!Number.isFinite(annualIncome) || annualIncome < 0) {
      setFormError("Please enter a valid non-negative annual income.");
      return;
    }

    setIsSubmitting(true);
    try {
      await queueSubmission({
        applicant_name: form.applicant_name.trim(),
        parent_or_spouse_name: form.parent_or_spouse_name.trim(),
        date_of_birth: form.date_of_birth,
        address: form.address.trim(),
        district: form.district.trim(),
        annual_income: annualIncome,
        income_source: form.income_source,
        purpose: form.purpose,
      });

      await db.drafts.delete("current");
      setForm(EMPTY_FORM_DATA);
      setLastSavedAt(null);

      // Attempt sync right away; if offline, it remains pending in IndexedDB.
      void flushOutbox();
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Could not save application locally."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8 sm:py-12">
      <main className="mx-auto max-w-2xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
              Income Certificate Application
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Your draft autosaves locally on this device and syncs when online.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${
              isOnline
                ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                : "bg-amber-50 text-amber-800 ring-amber-600/25"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isOnline ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            {isOnline ? "Online" : "Offline"}
          </span>
        </header>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <h2 className="text-base font-medium text-slate-900">
              Applicant Details
            </h2>
            <span className="text-xs text-slate-500">
              {lastSavedAt
                ? `Autosaved locally at ${new Date(lastSavedAt).toLocaleTimeString()}`
                : "Autosave enabled"}
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="applicant_name"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Full Name
                </label>
                <input
                  id="applicant_name"
                  name="applicant_name"
                  type="text"
                  required
                  minLength={2}
                  value={form.applicant_name}
                  onChange={updateField}
                  placeholder="e.g. Asha Devi"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="parent_or_spouse_name"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Parent / Spouse Name
                </label>
                <input
                  id="parent_or_spouse_name"
                  name="parent_or_spouse_name"
                  type="text"
                  required
                  minLength={2}
                  value={form.parent_or_spouse_name}
                  onChange={updateField}
                  placeholder="e.g. Ramesh Kumar"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="date_of_birth"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Date of Birth
                </label>
                <input
                  id="date_of_birth"
                  name="date_of_birth"
                  type="date"
                  required
                  value={form.date_of_birth}
                  onChange={updateField}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="district"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  District
                </label>
                <input
                  id="district"
                  name="district"
                  type="text"
                  required
                  minLength={2}
                  value={form.district}
                  onChange={updateField}
                  placeholder="e.g. Pune"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="address"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Residential Address
              </label>
              <textarea
                id="address"
                name="address"
                rows={3}
                required
                minLength={5}
                value={form.address}
                onChange={updateField}
                placeholder="House number, street, locality, PIN code"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="annual_income"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Annual Income (INR)
                </label>
                <input
                  id="annual_income"
                  name="annual_income"
                  type="number"
                  min={0}
                  step="0.01"
                  required
                  value={form.annual_income}
                  onChange={updateField}
                  placeholder="180000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="income_source"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Income Source
                </label>
                <select
                  id="income_source"
                  name="income_source"
                  required
                  value={form.income_source}
                  onChange={updateField}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                >
                  {INCOME_SOURCES.map((source) => (
                    <option key={source} value={source}>
                      {source}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="purpose"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Purpose
                </label>
                <select
                  id="purpose"
                  name="purpose"
                  required
                  value={form.purpose}
                  onChange={updateField}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20"
                >
                  {PURPOSES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {formError && (
              <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {formError}
              </p>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !draftLoaded}
              className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? "Saving..." : "Submit Application"}
            </button>
          </form>
        </section>

        {outboxItems && outboxItems.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <h2 className="mb-4 text-base font-medium text-slate-900">
              Submission Status
            </h2>
            <ul className="space-y-3">
              {outboxItems.map((item) => {
                const isConfirmed =
                  item.status === "confirmed" && Boolean(item.receiptNumber);

                return (
                  <li
                    key={item.operation_id}
                    className={`rounded-lg border p-4 ${
                      isConfirmed
                        ? "border-emerald-200 bg-emerald-50/70"
                        : "border-amber-200 bg-amber-50/70"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium text-slate-900">
                        {item.payload.applicant_name} — ₹
                        {item.payload.annual_income.toLocaleString("en-IN")}
                      </p>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          isConfirmed
                            ? "bg-emerald-700 text-white"
                            : "bg-amber-200 text-amber-900"
                        }`}
                      >
                        {isConfirmed
                          ? "Received by Office"
                          : item.status === "syncing"
                            ? "Sending to office..."
                            : "Pending sync"}
                      </span>
                    </div>

                    <div className="mt-2 space-y-1 text-xs text-slate-600">
                      <p>
                        Operation ID:{" "}
                        <code className="font-mono">{item.operation_id}</code>
                      </p>
                      {isConfirmed ? (
                        <>
                          <p>
                            Receipt No:{" "}
                            <strong className="text-emerald-900">
                              {item.receiptNumber}
                            </strong>
                          </p>
                          {item.receivedAt && (
                            <p>Confirmed at: {formatTime(item.receivedAt)}</p>
                          )}
                        </>
                      ) : (
                        <>
                          <p>
                            Saved on this device. Will sync automatically when
                            online.
                          </p>
                          {item.lastError && (
                            <p className="text-rose-700">
                              Last attempt: {item.lastError}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
