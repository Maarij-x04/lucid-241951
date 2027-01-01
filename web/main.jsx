import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  NavLink,
  Navigate,
  Route,
  Routes,
} from "react-router-dom";
import { Provider, useDispatch, useSelector } from "react-redux";
import { configureStore, createSlice } from "@reduxjs/toolkit";
import {
  deleteDraft,
  enqueue,
  listDrafts,
  pending,
  remove,
  saveDraft,
  saveSnapshot,
} from "./queue";
import "./style.css";

const initialState = {
  s: null,
  atlas: null,
  atlases: [],
  events: [],
  notes: { visible: [], rows: [] },
  bulletins: null,
  corrections: [],
  interpretations: null,
};

const slice = createSlice({
  name: "dream",
  initialState,
  reducers: {
    load: (state, action) => ({ ...state, ...action.payload }),
    reset: () => initialState,
  },
});

const store = configureStore({ reducer: slice.reducer });

function Download({ name, data }) {
  return (
    <a
      className="badge"
      download={name + ".json"}
      href={
        "data:application/json;charset=utf-8," +
        encodeURIComponent(JSON.stringify(data, null, 2))
      }
    >
      Export {name}.json
    </a>
  );
}

function cueText(seat, bit) {
  if (seat === "iris") return bit === "1" ? "Light" : "Shade";
  return bit === "1" ? "Sound" : "Quiet";
}

function Wave({ bits, label, seat, isAction }) {
  const arr = [...(bits || "")];
  return (
    <div>
      <strong className="mono">{label}</strong>
      <div className="wave" role="list" aria-label={label}>
        {arr.length === 0 && <span className="muted">— none yet</span>}
        {arr.map((b, i) => (
          <span key={i} role="listitem" className={b === "1" ? "high" : "low"}>
            {b}
            <small>
              {isAction ? (b === "1" ? "Release" : "Hold") : cueText(seat, b)}
            </small>
          </span>
        ))}
      </div>
    </div>
  );
}

function MessageBox({ message, channel, role }) {
  if (channel === "silent") {
    return (
      <div className="info-box" role="status">
        <strong>Silent mode:</strong> No message line is connected between Iris
        and Echo.
      </div>
    );
  }
  if (channel === role) {
    return (
      <div className="info-box" role="status">
        <strong>You are the sender ({role}):</strong> Your ordinary choice on
        the send beat is forwarded to your partner. You receive no
        acknowledgement of whether the line was clear or underwater.
      </div>
    );
  }
  if (message === "?") {
    return (
      <div className="info-box" role="alert">
        <strong>
          Message Lost (<code>?</code>) — Line Underwater:
        </strong>{" "}
        The message arrived unreadable because this world&apos;s line is
        underwater. You cannot tell which bit your partner chose on the send
        beat. Your choice must stay safe under both possible partner choices.
      </div>
    );
  }
  if (message === "_") {
    return (
      <p className="muted">
        <strong>
          Message status (<code>_</code>):
        </strong>{" "}
        No message has arrived yet on this beat.
      </p>
    );
  }
  return (
    <div className="info-box" role="status">
      <strong>Received Message:</strong>{" "}
      <span className="badge accent">
        {message} ({message === "1" ? "Release" : "Hold"})
      </span>{" "}
      from {channel}.
    </div>
  );
}

/* ================= /atlas ================= */
function AtlasPage({ atlas, atlases, api, keeper, refresh, task, busy }) {
  const [rawJson, setRawJson] = useState("");
  const [uploadMsg, setUploadMsg] = useState("");

  async function handleUpload(e) {
    e.preventDefault();
    await task(async () => {
      const res = await api("api/atlases", { raw: rawJson });
      setUploadMsg(
        `Registered revision ${res.revision.slice(0, 12)}… (${res.title})`,
      );
      setRawJson("");
      await refresh();
    });
  }

  return (
    <>
      <section className="card">
        <h2>Current Atlas: {atlas.title}</h2>
        <p className="muted">
          Immutable SHA-256 Revision:{" "}
          <code className="mono">{atlas.revision || "local"}</code> · Weights:{" "}
          <strong>[{atlas.weights.join(", ")}]</strong> · Horizon H ={" "}
          {atlas.weights.length} · Send after beat {atlas.sendAfter}
        </p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>World</th>
                <th>Place</th>
                <th>Iris Signals</th>
                <th>Echo Signals</th>
                <th>Link</th>
                <th>Tiles (00,01,10,11)</th>
              </tr>
            </thead>
            <tbody>
              {atlas.worlds.map((w) => (
                <tr key={w.id}>
                  <td>
                    <strong>{w.id}</strong>
                  </td>
                  <td>{w.place}</td>
                  <td className="mono">
                    {w.iris} (
                    {[...w.iris].map((b) => cueText("iris", b)).join(" → ")})
                  </td>
                  <td className="mono">
                    {w.echo} (
                    {[...w.echo].map((b) => cueText("echo", b)).join(" → ")})
                  </td>
                  <td>
                    <span
                      className={`badge ${w.link === "lost" ? "warn" : "ok"}`}
                    >
                      {w.link}
                    </span>
                  </td>
                  <td className="mono">{w.tiles.join(" | ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Vocabulary Legend</h2>
        <div className="grid-2">
          <div>
            <ul>
              <li>
                <strong>0 / 1 (Action):</strong> <code>0</code> = Hold,{" "}
                <code>1</code> = Release
              </li>
              <li>
                <strong>0 / 1 (Iris Cue):</strong> <code>0</code> = Shade,{" "}
                <code>1</code> = Light
              </li>
              <li>
                <strong>0 / 1 (Echo Cue):</strong> <code>0</code> = Quiet,{" "}
                <code>1</code> = Sound
              </li>
              <li>
                <strong>Tile Index:</strong> <code>2 × iris + echo</code>{" "}
                (order: 00, 01, 10, 11)
              </li>
            </ul>
          </div>
          <div>
            <ul>
              <li>
                <strong>+ :</strong> Preserves memory, earns beat weight, clears
                prior miss
              </li>
              <li>
                <strong>- :</strong> Earns 0; two consecutive <code>-</code>{" "}
                fracture the dream
              </li>
              <li>
                <strong>X :</strong> Immediately fractures the dream
              </li>
              <li>
                <strong>Message:</strong> <code>_</code> none yet,{" "}
                <code>?</code> underwater/lost, <code>0/1</code> bit
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section className="card">
        <h2>Registered Atlas Revisions</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>SHA-256 Revision</th>
                <th>Uploaded By</th>
              </tr>
            </thead>
            <tbody>
              {atlases.map((a) => (
                <tr key={a.revision}>
                  <td>{a.title}</td>
                  <td className="mono">{a.revision.slice(0, 16)}…</td>
                  <td>{a.uploadedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {keeper && (
          <form onSubmit={handleUpload} style={{ marginTop: 14 }}>
            <h3>Register Third Atlas (JSON)</h3>
            <label>
              Upload JSON file
              <input
                type="file"
                accept=".json,application/json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file) setRawJson(await file.text());
                }}
              />
            </label>
            <label>
              Or paste raw atlas JSON
              <textarea
                rows={5}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
                placeholder='{"title":"...","weights":[2,5],"sendAfter":1,"worlds":[...]}'
              />
            </label>
            <button className="primary" disabled={busy || !rawJson.trim()}>
              Validate &amp; Register Atlas
            </button>
            {uploadMsg && <p className="badge ok">{uploadMsg}</p>}
          </form>
        )}
      </section>
    </>
  );
}

/* ================= /theatre ================= */
function TheatrePage({
  s,
  atlas,
  role,
  id,
  keeper,
  command,
  busy,
  at,
  drafts,
  onDraftChoice,
  onSubmitDraft,
  online,
  events,
}) {
  const [world, setWorld] = useState("");
  const [channel, setChannel] = useState("silent");
  const [mode, setMode] = useState("rehearsal");
  const [drawMode, setDrawMode] = useState("live");
  const [ticketIndex, setTicketIndex] = useState(0);

  const selectedWorld = world || atlas.worlds[0]?.id || "";

  return (
    <>
      {!online && (
        <div className="info-box" role="alert">
          You are offline. You may draft a choice locally in IndexedDB, but a
          draft cannot advance the dream until reconnected and accepted.
        </div>
      )}

      <fieldset
        disabled={busy || at !== ""}
        style={{ border: 0, padding: 0, margin: 0 }}
      >
        {s.phase === "Asleep" && (
          <section className="card">
            <h2>Asleep — Ready to Open</h2>
            {keeper ? (
              <>
                <div className="controls-inline">
                  <label>
                    World (Keeper private choice)
                    <select
                      value={selectedWorld}
                      onChange={(e) => setWorld(e.target.value)}
                    >
                      {atlas.worlds.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.id} — {w.place} ({w.link})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Channel Mode
                    <select
                      value={channel}
                      onChange={(e) => setChannel(e.target.value)}
                    >
                      <option value="silent">silent</option>
                      <option value="iris">iris → echo</option>
                      <option value="echo">echo → iris</option>
                    </select>
                  </label>
                  <label>
                    Dive Designation
                    <select
                      value={mode}
                      onChange={(e) => setMode(e.target.value)}
                    >
                      <option value="rehearsal">
                        Rehearsal (free choices)
                      </option>
                      <option value="official">
                        Official (pinned lottery draw)
                      </option>
                    </select>
                  </label>
                </div>
                {mode === "official" && (
                  <div className="controls-inline" style={{ marginTop: 10 }}>
                    <label>
                      Draw Mode
                      <select
                        value={drawMode}
                        onChange={(e) => setDrawMode(e.target.value)}
                      >
                        <option value="live">
                          Live unbiased draw (crypto.randomInt)
                        </option>
                        <option value="test">
                          Test mode (recorded ticket index)
                        </option>
                      </select>
                    </label>
                    {drawMode === "test" && (
                      <label>
                        Ticket Index
                        <input
                          type="number"
                          min={0}
                          value={ticketIndex}
                          onChange={(e) =>
                            setTicketIndex(Number(e.target.value))
                          }
                        />
                      </label>
                    )}
                  </div>
                )}
                <div style={{ marginTop: 12 }}>
                  <button
                    className="primary"
                    onClick={() =>
                      command("open", {
                        world: selectedWorld,
                        channel,
                        mode,
                        atlasRevision: atlas.revision,
                        ...(mode === "official"
                          ? {
                              drawMode,
                              ...(drawMode === "test" ? { ticketIndex } : {}),
                            }
                          : {}),
                      })
                    }
                  >
                    Open Dive
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">
                Waiting for the keeper to open dive <strong>{id}</strong>.
              </p>
            )}
          </section>
        )}

        {s.signal && (
          <section className="card">
            <h2>
              {s.phase === "Awake"
                ? "Awake — Waiting for Publication"
                : `Beat ${s.beat} of ${atlas.weights.length}`}
            </h2>
            <p className="muted">
              Seat: <strong>{role}</strong> · Mode:{" "}
              <strong>{s.mode || "rehearsal"}</strong> · Channel:{" "}
              <strong>{s.channel}</strong>
            </p>
            <div className="grid-2">
              <Wave
                bits={s.signal.prefix}
                label="Your Observation Prefix"
                seat={role}
              />
              <Wave
                bits={s.signal.own}
                label="Your Completed Choices"
                seat={role}
                isAction
              />
            </div>
            <MessageBox
              message={s.signal.message}
              channel={s.channel}
              role={role}
            />
            {s.prescribed && (
              <div className="info-box">
                <strong>Official Prescribed Action:</strong> Key{" "}
                <code className="mono">{s.prescribed.key}</code> →{" "}
                <span className="badge accent">
                  {s.prescribed.bit} (
                  {s.prescribed.bit === 1 ? "Release" : "Hold"})
                </span>
              </div>
            )}
            {s.phase === "Dreaming" &&
              (s.submitted ? (
                <p>
                  <span className="badge ok">
                    Choice Sealed for Beat {s.beat}
                  </span>{" "}
                  <span className="muted">
                    Waiting for the next beat to resolve.
                  </span>
                </p>
              ) : (
                <div style={{ marginTop: 12 }}>
                  <button
                    className="primary"
                    onClick={() =>
                      online
                        ? command("choose", {
                            seat: role,
                            bit: 0,
                            beat: s.beat,
                          })
                        : onDraftChoice(role, s.beat, 0)
                    }
                  >
                    {online ? "Choose 0 (Hold)" : "Draft 0 (Hold) Offline"}
                  </button>
                  <button
                    className="primary"
                    onClick={() =>
                      online
                        ? command("choose", {
                            seat: role,
                            bit: 1,
                            beat: s.beat,
                          })
                        : onDraftChoice(role, s.beat, 1)
                    }
                  >
                    {online
                      ? "Choose 1 (Release)"
                      : "Draft 1 (Release) Offline"}
                  </button>
                  {online && (
                    <>
                      <button onClick={() => onDraftChoice(role, s.beat, 0)}>
                        Save Draft 0
                      </button>
                      <button onClick={() => onDraftChoice(role, s.beat, 1)}>
                        Save Draft 1
                      </button>
                    </>
                  )}
                </div>
              ))}
          </section>
        )}

        {drafts.length > 0 && (
          <section className="card">
            <h3>Local Draft Queue (IndexedDB)</h3>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Beat</th>
                    <th>Choice</th>
                    <th>Status</th>
                    <th>Command Key</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {drafts.map((d) => (
                    <tr key={d.key}>
                      <td>{d.beat}</td>
                      <td>
                        {d.bit} ({d.bit === 1 ? "Release" : "Hold"})
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            d.status === "sealed" || d.status === "resolved"
                              ? "ok"
                              : d.status === "rejected" ||
                                  d.status === "superseded"
                                ? "danger"
                                : "warn"
                          }`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="mono">{d.key.slice(0, 14)}…</td>
                      <td>
                        {d.status === "drafted" && (
                          <button
                            disabled={!online || busy}
                            onClick={() => onSubmitDraft(d)}
                          >
                            Submit Draft
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {s.trace && (
          <section className="card">
            <h2>
              World {s.world} ·{" "}
              {s.result.broken ? (
                <span className="badge danger">
                  Fractured ({s.result.firstFractureReason}) — Eligible: none
                </span>
              ) : (
                <span className="badge ok">
                  Intact — Score {s.result.eligibleScore ?? s.result.total}
                </span>
              )}
            </h2>
            <p className="muted">
              Diagnostic points accumulated:{" "}
              {s.result.diagnosticPoints ?? s.result.total} · Phase: {s.phase} ·
              Version: v{s.version}
              {s.draw && (
                <>
                  {" "}
                  · Draw mode: <strong>{s.draw.mode}</strong> · Ticket{" "}
                  <strong>{s.draw.ticketIndex}</strong> / {s.draw.ticketTotal}{" "}
                  (policy #{s.draw.drawnPolicyIndex})
                </>
              )}
            </p>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Beat</th>
                    <th>Iris</th>
                    <th>Echo</th>
                    <th>Tile Pos</th>
                    <th>Tile</th>
                    <th>Outcome</th>
                    <th>Points</th>
                    <th>Diagnostic Total</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {s.result.log.map((row) => (
                    <tr key={row.beat}>
                      <td>{row.beat}</td>
                      <td>{row.iris}</td>
                      <td>{row.echo}</td>
                      <td>{row.tilePos}</td>
                      <td className="mono">{row.tileStr}</td>
                      <td className="mono">
                        <strong>{row.tile}</strong>
                      </td>
                      <td>{row.points}</td>
                      <td>{row.total}</td>
                      <td>{row.broken ? "Fractured" : "Intact"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {keeper && s.phase === "Dreaming" && (
              <p className="muted" style={{ marginTop: 10 }}>
                Pending sealed seats:{" "}
                {Object.keys(s.pending || {}).length === 0
                  ? "none"
                  : Object.entries(s.pending)
                      .map(([seat, b]) => `${seat}=${b}`)
                      .join(", ")}
              </p>
            )}
            {keeper && s.phase === "Awake" && (
              <button
                className="primary"
                style={{ marginTop: 10 }}
                onClick={() => command("publish")}
              >
                Publish Memory
              </button>
            )}
          </section>
        )}

        {keeper && s.phase !== "Asleep" && events.length > 0 && (
          <section className="card">
            <h3>Linked Private Histories (Keeper View)</h3>
            <p className="muted">
              Latest committed journal has {events.length} decision(s). Compare
              how each seat builds its local history key independently.
            </p>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Version</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Beat</th>
                    <th>Phase After</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e) => (
                    <tr key={e.version}>
                      <td>v{e.version}</td>
                      <td>{e.actor}</td>
                      <td>
                        {e.command.action} {e.command.bit ?? ""}
                      </td>
                      <td>
                        {e.snapshot.trace.length +
                          (e.snapshot.phase === "Dreaming" ? 1 : 0)}
                      </td>
                      <td>{e.snapshot.phase}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </fieldset>
    </>
  );
}

/* ================= /lab ================= */
function LabPage({ atlas, api, path, task, busy }) {
  const [channel, setChannel] = useState("silent");
  const [underwater, setUnderwater] = useState(false);
  const [plan, setPlan] = useState(null);
  const [oracle, setOracle] = useState(null);
  const [selectedRun, setSelectedRun] = useState(null);
  const [compareA, setCompareA] = useState(0);
  const [compareB, setCompareB] = useState(1);

  return (
    <>
      <section className="card">
        <h2>Policy Laboratory</h2>
        <div className="controls-inline">
          <label>
            Channel
            <select
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setPlan(null);
                setSelectedRun(null);
              }}
            >
              <option value="silent">silent</option>
              <option value="iris">iris → echo</option>
              <option value="echo">echo → iris</option>
            </select>
          </label>
          <label>
            Scenario
            <select
              value={underwater ? "underwater" : "standard"}
              onChange={(e) => {
                setUnderwater(e.target.value === "underwater");
                setPlan(null);
                setSelectedRun(null);
              }}
            >
              <option value="standard">Standard atlas links</option>
              <option value="underwater">
                Underwater (≤1 extra lost world)
              </option>
            </select>
          </label>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              task(async () => {
                const [p, o] = await Promise.all([
                  api(
                    `${path}/plan?channel=${channel}&underwater=${underwater}`,
                  ),
                  api(`${path}/keeper-advantage?channel=${channel}`),
                ]);
                setPlan(p);
                setOracle(o);
              })
            }
          >
            Search Exact Strategy Space
          </button>
        </div>
      </section>

      {oracle && (
        <section className="card">
          <h3>Keeper&apos;s Oracle Advantage ({oracle.channel})</h3>
          <p className="muted">
            Min of world maxima:{" "}
            <strong>{oracle.minOfMaxima ?? "Unpreservable"}</strong> · Locally
            implementable:{" "}
            <strong>{oracle.locallyImplementable ? "Yes" : "No"}</strong>
            {oracle.unpreservableWorlds.length > 0 && (
              <>
                {" "}
                · Unpreservable worlds: {oracle.unpreservableWorlds.join(", ")}
              </>
            )}
          </p>
          {oracle.violation && (
            <div className="info-box">
              <strong>Local-Knowledge Violation:</strong> Seat{" "}
              <strong>{oracle.violation.seat}</strong> has identical history{" "}
              <code className="mono">{oracle.violation.historyKey}</code> in
              world <strong>{oracle.violation.worldA}</strong> (needs{" "}
              {oracle.violation.choiceA}) and world{" "}
              <strong>{oracle.violation.worldB}</strong> (needs{" "}
              {oracle.violation.choiceB}).
            </div>
          )}
        </section>
      )}

      {plan && (
        <>
          <section className="card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <h2>
                {plan.status === "No safe policy"
                  ? "No safe policy"
                  : `Best Pure Floor: ${plan.bestPureFloor}`}
              </h2>
              <Download name={`policies-${channel}`} data={plan} />
            </div>
            <p className="muted">
              Distinct safe vectors: <strong>{plan.distinctSafeVectors}</strong>{" "}
              · Explored: {plan.explored} · Pruned: {plan.prunedCount} ·
              Runtime: {plan.runtimeMs}ms · Case order:{" "}
              <code className="mono">[{plan.caseOrder.join(", ")}]</code>
            </p>
            {plan.leaders.length > 0 && (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Policy</th>
                      <th>Floor</th>
                      <th>Sum</th>
                      {plan.caseOrder.map((cid) => (
                        <th key={cid}>{cid}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {plan.leaders.map((p, idx) => (
                      <tr key={idx}>
                        <td>
                          <strong>Plan {idx + 1}</strong>
                        </td>
                        <td>{p.floor}</td>
                        <td>{p.sum}</td>
                        {p.rows.map((r) => (
                          <td key={r.caseId} className="cell-btn">
                            <button
                              onClick={() =>
                                setSelectedRun({ planIdx: idx + 1, row: r })
                              }
                            >
                              {r.total}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedRun && (
            <section className="card">
              <h3>
                Supporting Run — Plan {selectedRun.planIdx} · Case{" "}
                {selectedRun.row.caseId} · Score {selectedRun.row.total}
              </h3>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Beat</th>
                      <th>Iris</th>
                      <th>Echo</th>
                      <th>Tile</th>
                      <th>Points</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRun.row.log.map((l) => (
                      <tr key={l.beat}>
                        <td>{l.beat}</td>
                        <td>{l.iris}</td>
                        <td>{l.echo}</td>
                        <td className="mono">{l.tile}</td>
                        <td>{l.points}</td>
                        <td>{l.total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {plan.leaders.length >= 2 && (
            <section className="card">
              <h3>Side-by-Side Policy Comparison</h3>
              <div className="controls-inline" style={{ marginBottom: 10 }}>
                <label>
                  Left Policy
                  <select
                    value={compareA}
                    onChange={(e) => setCompareA(Number(e.target.value))}
                  >
                    {plan.leaders.map((_, i) => (
                      <option key={i} value={i}>
                        Plan {i + 1} (floor {plan.leaders[i].floor})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Right Policy
                  <select
                    value={compareB}
                    onChange={(e) => setCompareB(Number(e.target.value))}
                  >
                    {plan.leaders.map((_, i) => (
                      <option key={i} value={i}>
                        Plan {i + 1} (floor {plan.leaders[i].floor})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="side-by-side">
                {[compareA, compareB].map((idx, pos) => {
                  const p = plan.leaders[idx];
                  if (!p) return null;
                  return (
                    <div key={pos}>
                      <strong>
                        Plan {idx + 1} · Floor {p.floor} · [{p.pay.join(", ")}]
                      </strong>
                      <pre>{p.canonical}</pre>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}

/* ================= /certificates ================= */
function CertificatesPage({ api, path, task, busy }) {
  const [underwater, setUnderwater] = useState(false);
  const [certs, setCerts] = useState(null);

  async function computeAll() {
    await task(async () => {
      const [silent, iris, echo] = await Promise.all([
        api(`${path}/lottery?channel=silent&underwater=${underwater}`),
        api(`${path}/lottery?channel=iris&underwater=${underwater}`),
        api(`${path}/lottery?channel=echo&underwater=${underwater}`),
      ]);
      setCerts({ silent, iris, echo });
    });
  }

  return (
    <>
      <section className="card">
        <h2>Exact Shared Lottery Certificates</h2>
        <p className="muted">
          Solved using exact BigInt rational Simplex with dual upper-bound proof{" "}
          <code>q</code>. Ties recommend: silent, then iris, then echo.
        </p>
        <div className="controls-inline">
          <label>
            Mode
            <select
              value={underwater ? "underwater" : "standard"}
              onChange={(e) => {
                setUnderwater(e.target.value === "underwater");
                setCerts(null);
              }}
            >
              <option value="standard">Standard links</option>
              <option value="underwater">
                Underwater (≤1 extra lost world)
              </option>
            </select>
          </label>
          <button className="primary" disabled={busy} onClick={computeAll}>
            Compute &amp; Compare All 3 Modes
          </button>
        </div>
      </section>

      {certs && (
        <section className="card">
          <h3>Exact Mode Comparison</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Mode</th>
                  <th>Status</th>
                  <th>Pure Floor</th>
                  <th>Exact Value</th>
                  <th>Decimal</th>
                  <th>Tickets</th>
                  <th>Tight Cases</th>
                  <th>Certificate</th>
                </tr>
              </thead>
              <tbody>
                {["silent", "iris", "echo"].map((m) => {
                  const c = certs[m];
                  return (
                    <tr key={m}>
                      <td>
                        <strong>{m}</strong>
                      </td>
                      <td>
                        <span
                          className={`badge ${c.supported ? "ok" : "danger"}`}
                        >
                          {c.supported ? "Verified Exact" : c.status}
                        </span>
                      </td>
                      <td>{c.pureFloor ?? "—"}</td>
                      <td className="mono">{c.value?.text ?? "—"}</td>
                      <td>{c.value ? c.value.approx.toFixed(6) : "—"}</td>
                      <td className="mono">{c.ticketTotal ?? "—"}</td>
                      <td className="mono">
                        {c.tightCases?.join(", ") ?? "—"}
                      </td>
                      <td>
                        <Download
                          name={`cert-${m}-${underwater ? "underwater" : "std"}`}
                          data={c}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {["silent", "iris", "echo"].map((m) => {
            const c = certs[m];
            if (!c.supported) return null;
            return (
              <details key={m} style={{ marginTop: 12 }}>
                <summary className="mono">
                  {m} details — value {c.value.text} ({c.supported.length}{" "}
                  supported policies, {c.ticketTotal} tickets)
                </summary>
                <div className="side-by-side" style={{ marginTop: 8 }}>
                  <div>
                    <strong>Supported Policies (Primal p)</strong>
                    <pre>
                      {JSON.stringify(
                        c.supported.map((s) => ({
                          index: s.index,
                          tickets: s.tickets,
                          prob: s.probability.text,
                          pay: s.pay,
                          dualExp: s.dualExpectation.text,
                        })),
                        null,
                        2,
                      )}
                    </pre>
                  </div>
                  <div>
                    <strong>Dual World Weights (q)</strong>
                    <pre>
                      {JSON.stringify(
                        c.dualDistribution.map((d) => ({
                          case: d.caseId,
                          q: d.weight.text,
                          expectedScore: d.expectedScore.text,
                          tight: d.tight,
                        })),
                        null,
                        2,
                      )}
                    </pre>
                  </div>
                </div>
              </details>
            );
          })}
        </section>
      )}
    </>
  );
}

/* ================= /archive ================= */
function ArchivePage({
  s,
  atlas,
  events,
  notes,
  bulletins,
  interpretations,
  keeper,
  api,
  path,
  refresh,
  task,
  busy,
  draftNotes,
  annotate,
  syncNotes,
}) {
  const [replayIdx, setReplayIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteBeat, setNoteBeat] = useState(1);
  const [fromBeat, setFromBeat] = useState(1);
  const [toBeat, setToBeat] = useState(3);
  const [tilesStr, setTilesStr] = useState("++++,++++");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (!playing || !s.trace?.length) return;
    const t = setInterval(() => {
      setReplayIdx((prev) => {
        if (prev >= s.trace.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 900);
    return () => clearInterval(t);
  }, [playing, s.trace?.length]);

  async function addCorrection(e) {
    e.preventDefault();
    const tiles = tilesStr.split(",").map((x) => x.trim());
    await task(async () => {
      await api(`${path}/corrections`, {
        world: s.world,
        fromBeat: Number(fromBeat),
        toBeat: Number(toBeat),
        tiles,
        reason,
      });
      setReason("");
      await refresh();
    });
  }

  return (
    <>
      <section className="card">
        <h2>Public Replay</h2>
        {s.trace ? (
          <>
            <div>
              <button
                onClick={() => {
                  setPlaying(false);
                  setReplayIdx(0);
                }}
              >
                Start
              </button>
              <button
                onClick={() => {
                  setPlaying(false);
                  setReplayIdx((i) => Math.max(0, i - 1));
                }}
              >
                Step Back
              </button>
              <button className="primary" onClick={() => setPlaying((p) => !p)}>
                {playing ? "Pause" : "Play"}
              </button>
              <button
                onClick={() => {
                  setPlaying(false);
                  setReplayIdx((i) => Math.min(s.trace.length, i + 1));
                }}
              >
                Step Forward
              </button>
              <span className="badge" style={{ marginLeft: 8 }}>
                Showing {replayIdx} / {s.trace.length} beats
              </span>
            </div>
            <div className="scroll" style={{ marginTop: 10 }}>
              <table>
                <thead>
                  <tr>
                    <th>Beat</th>
                    <th>Iris</th>
                    <th>Echo</th>
                    <th>Outcome</th>
                    <th>Points</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {s.result.log.slice(0, replayIdx).map((l) => (
                    <tr key={l.beat}>
                      <td>{l.beat}</td>
                      <td>{l.iris}</td>
                      <td>{l.echo}</td>
                      <td className="mono">{l.tile}</td>
                      <td>{l.points}</td>
                      <td>{l.total}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted">
            Replay becomes available to guides after publication.
          </p>
        )}
      </section>

      <section className="card">
        <h2>Journal &amp; Worker Projections</h2>
        {events.length > 0 ? (
          <Download name={`journal-${s.world || "dive"}`} data={events} />
        ) : (
          <p className="muted">No public journal available yet.</p>
        )}
        {bulletins && (
          <p className="muted">
            Contiguous projections completed:{" "}
            <strong>{bulletins.contiguousUpTo}</strong> /{" "}
            {bulletins.maxDecisionVersion} (gaps: {bulletins.gaps.length})
          </p>
        )}
      </section>

      {s.phase === "Published" && interpretations && (
        <section className="card">
          <h2>Bitemporal Scoring Interpretations</h2>
          <div className="grid-2">
            {interpretations.timeline.map((interp) => (
              <div
                key={interp.archiveSeq}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 12,
                }}
              >
                <h3>
                  Sequence {interp.archiveSeq}{" "}
                  {interp.archiveSeq === 0 ? "(Original Atlas)" : "(Corrected)"}
                </h3>
                <p className="muted">
                  Status:{" "}
                  <strong>
                    {interp.result.broken
                      ? `Fractured (${interp.result.firstFractureReason})`
                      : `Intact (${interp.result.eligibleScore})`}
                  </strong>
                </p>
                <ul>
                  {interp.sources.map((src) => (
                    <li key={src.beat} className="mono">
                      Beat {src.beat}: tile {src.tile} (from seq {src.seq},{" "}
                      {src.interval})
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {keeper && (
            <form onSubmit={addCorrection} style={{ marginTop: 14 }}>
              <h3>Append Bitemporal Correction [fromBeat, toBeat)</h3>
              <div className="controls-inline">
                <label>
                  fromBeat (inclusive)
                  <input
                    type="number"
                    min={1}
                    max={atlas.weights.length}
                    value={fromBeat}
                    onChange={(e) => setFromBeat(e.target.value)}
                  />
                </label>
                <label>
                  toBeat (exclusive)
                  <input
                    type="number"
                    min={2}
                    max={atlas.weights.length + 1}
                    value={toBeat}
                    onChange={(e) => setToBeat(e.target.value)}
                  />
                </label>
                <label>
                  Tiles (comma-separated)
                  <input
                    value={tilesStr}
                    onChange={(e) => setTilesStr(e.target.value)}
                  />
                </label>
                <label>
                  Reason
                  <input
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Archivist correction note"
                  />
                </label>
              </div>
              <button
                className="primary"
                style={{ marginTop: 10 }}
                disabled={busy}
              >
                Append Correction
              </button>
            </form>
          )}
        </section>
      )}

      {s.phase === "Published" && (
        <section className="card">
          <h2>Frame Annotations (OR-Set CRDT)</h2>
          <div className="controls-inline">
            <label>
              Beat
              <input
                type="number"
                min={1}
                max={atlas.weights.length}
                value={noteBeat}
                onChange={(e) => setNoteBeat(Number(e.target.value))}
              />
            </label>
            <label>
              Annotation Text (case-sensitive)
              <input
                value={noteText}
                maxLength={90}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Note for this resolved beat"
              />
            </label>
            <button
              className="primary"
              disabled={!noteText.trim()}
              onClick={() =>
                task(async () => {
                  await annotate(noteText.trim(), "add", noteBeat);
                  setNoteText("");
                })
              }
            >
              Add Note
            </button>
            <button onClick={() => task(syncNotes)}>Sync Queue</button>
          </div>
          {draftNotes.map((r) => (
            <p key={r.tag} className="muted">
              Queued offline · Beat {r.payload.beat} · {r.payload.text}
            </p>
          ))}
          <ul style={{ marginTop: 10 }}>
            {notes.visible.map((n) => (
              <li key={n.key}>
                <span className="badge">Beat {n.beat}</span>{" "}
                <strong>{n.text}</strong>{" "}
                <span className="muted">
                  (by {n.authors.join(", ")}, tags: {n.tags.length})
                </span>{" "}
                <button
                  onClick={() =>
                    task(() => annotate(n.text, "remove", n.beat, n.tags))
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/* ================= Main App ================= */
function App() {
  const dispatch = useDispatch();
  const { s, atlas, atlases, events, notes, bulletins, interpretations } =
    useSelector((x) => x);

  const [role, setRole] = useState("keeper");
  const [password, setPassword] = useState("");
  const [id, setId] = useState("arch");
  const [token, setToken] = useState(
    () => sessionStorage.getItem("lucid_token") || "",
  );
  const [refreshToken, setRefreshToken] = useState(
    () => sessionStorage.getItem("lucid_refresh") || "",
  );
  const [at, setAt] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [drafts, setDrafts] = useState([]);
  const [draftNotes, setDraftNotes] = useState([]);
  const esRef = useRef(null);

  const path = "api/dive/" + id;
  const keeper = role === "keeper";

  async function api(url, data, overrideToken) {
    const authToken = overrideToken ?? token;
    const res = await fetch("/" + url, {
      method: data ? "POST" : "GET",
      headers: {
        Authorization: authToken ? "Bearer " + authToken : "",
        "Content-Type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    if (
      res.status === 401 &&
      refreshToken &&
      url !== "refresh" &&
      url !== "login"
    ) {
      // Attempt session renewal automatically
      const rr = await fetch("/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (rr.ok) {
        const pair = await rr.json();
        setToken(pair.token);
        setRefreshToken(pair.refreshToken);
        sessionStorage.setItem("lucid_token", pair.token);
        sessionStorage.setItem("lucid_refresh", pair.refreshToken);
        return api(url, data, pair.token);
      }
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(json.message || `HTTP ${res.status}`);
    return json;
  }

  async function task(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    const [stateRes, atlasRes, atlasesRes] = await Promise.all([
      api(path + (at === "" ? "" : "?at=" + at)),
      api("api/atlas"),
      api("api/atlases").catch(() => []),
    ]);
    const isPub = stateRes.phase === "Published";
    const [evRes, notesRes, bullRes, interpRes] = await Promise.all([
      keeper || isPub ? api(path + "/events").catch(() => []) : [],
      isPub
        ? api(path + "/notes").catch(() => ({ visible: [], rows: [] }))
        : { visible: [], rows: [] },
      keeper || isPub ? api(path + "/bulletins").catch(() => null) : null,
      isPub && stateRes.world
        ? api(path + "/interpretations").catch(() => null)
        : null,
    ]);
    dispatch(
      slice.actions.load({
        s: stateRes,
        atlas: atlasRes,
        atlases: atlasesRes,
        events: evRes,
        notes: notesRes,
        bulletins: bullRes,
        interpretations: interpRes,
      }),
    );
    await saveSnapshot({
      id: `${id}:${role}`,
      state: stateRes,
      savedAt: Date.now(),
    }).catch(() => null);
    setDrafts(
      (await listDrafts()).filter((d) => d.dive === id && d.role === role),
    );
  }

  async function command(action, extra = {}) {
    await task(async () => {
      const payload = {
        action,
        ...extra,
        key: extra.key || crypto.randomUUID(),
        ...(action !== "choose" ? { version: s.version } : {}),
      };
      await api(path, payload);
      await refresh();
    });
  }

  async function onDraftChoice(seat, beat, bit) {
    const key = crypto.randomUUID();
    await saveDraft({
      key,
      dive: id,
      role: seat,
      beat,
      bit,
      status: "drafted",
      createdAt: new Date().toISOString(),
    });
    setDrafts(
      (await listDrafts()).filter((d) => d.dive === id && d.role === role),
    );
  }

  async function onSubmitDraft(d) {
    await task(async () => {
      try {
        await api(path, {
          action: "choose",
          seat: d.role,
          beat: d.beat,
          bit: d.bit,
          key: d.key,
        });
        await saveDraft({ ...d, status: "sealed" });
        await refresh();
      } catch (e) {
        const msg = e.message || "";
        const status = msg.includes("already sealed")
          ? "superseded"
          : "rejected";
        await saveDraft({ ...d, status, error: msg });
        setDrafts(
          (await listDrafts()).filter((x) => x.dive === id && x.role === role),
        );
        throw e;
      }
    });
  }

  async function annotate(text, op, beat, explicitSeen) {
    const tag = crypto.randomUUID();
    const seen =
      explicitSeen ??
      notes.visible
        .filter((n) => n.text === text && n.beat === beat)
        .flatMap((n) => n.tags || [n.tag]);
    await enqueue({
      tag,
      id,
      role,
      payload: { tag, version: s.version, beat, text, op, seen },
    });
    setDraftNotes(
      (await pending()).filter((x) => x.role === role && x.id === id),
    );
    if (navigator.onLine) await syncNotes();
  }

  async function syncNotes() {
    const list = (await pending()).filter(
      (x) => x.role === role && x.id === id,
    );
    for (const row of list) {
      await api(path + "/notes", row.payload);
      await remove(row.tag);
    }
    setDraftNotes([]);
    await refresh();
  }

  async function logout() {
    await fetch("/logout", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ refreshToken }),
    }).catch(() => null);
    sessionStorage.removeItem("lucid_token");
    sessionStorage.removeItem("lucid_refresh");
    setToken("");
    setRefreshToken("");
    dispatch(slice.actions.reset());
  }

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    task(refresh);
    const t = setInterval(() => {
      if (navigator.onLine) refresh().catch(() => null);
    }, 2500);
    // Live SSE projection feed
    if (esRef.current) esRef.current.close();
    const es = new EventSource(
      `/${path}/feed?token=${encodeURIComponent(token)}`,
    );
    es.onmessage = () => {
      if (navigator.onLine) refresh().catch(() => null);
    };
    esRef.current = es;
    return () => {
      clearInterval(t);
      es.close();
    };
  }, [token, at, id]);

  if (!token) {
    return (
      <main className="login">
        <span className="badge mono">CS-301L / MEMORY THEATRE</span>
        <h1>Lucid</h1>
        <p className="muted">One city · two guides · exact guarantees</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            task(async () => {
              const pair = await api("login", { name: role, password });
              setToken(pair.token);
              setRefreshToken(pair.refreshToken);
              sessionStorage.setItem("lucid_token", pair.token);
              sessionStorage.setItem("lucid_refresh", pair.refreshToken);
              setPassword("");
            });
          }}
        >
          <label>
            Seat
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="keeper">keeper</option>
              <option value="iris">iris</option>
              <option value="echo">echo</option>
            </select>
          </label>
          <label>
            Passphrase
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          <label>
            Dive Name (1–40 lowercase, digits, hyphens)
            <input
              required
              pattern="[a-z0-9-]{1,40}"
              value={id}
              onChange={(e) => setId(e.target.value)}
            />
          </label>
          <button className="primary" style={{ width: "100%", marginTop: 10 }}>
            Enter Theatre
          </button>
        </form>
        {error && (
          <div className="alert-box" role="alert">
            {error}
          </div>
        )}
      </main>
    );
  }

  if (!s || !atlas) {
    return (
      <main>
        <p>Opening theatre…</p>
        {error && (
          <div className="alert-box" role="alert">
            {error}
          </div>
        )}
      </main>
    );
  }

  return (
    <main id="main-content">
      <a className="skip-link" href="#route-view">
        Skip to main view
      </a>
      <header className="topbar">
        <div>
          <span className="badge mono">
            LUCID / {id} / {role}
          </span>
          <h1>{s.title}</h1>
        </div>
        <div>
          <span
            className={`badge ${online ? "ok" : "warn"}`}
            style={{ marginRight: 8 }}
          >
            {online ? "Online" : "Offline"}
          </span>
          <button onClick={() => task(refresh)}>Refresh</button>
          <button onClick={logout}>Sign Out</button>
        </div>
      </header>

      <div className="status-bar" aria-live="polite">
        <div>
          <strong>{s.phase}</strong>
          {s.version !== undefined && <span> · v{s.version}</span>}
          {s.channel && <span> · {s.channel}</span>}
        </div>
        {keeper && (
          <select
            aria-label="Inspect version"
            value={at}
            onChange={(e) => setAt(e.target.value)}
            style={{ width: "auto" }}
          >
            <option value="">Live</option>
            {[0, ...events.map((e) => e.version)].map((v) => (
              <option key={v} value={v}>
                Version {v}
              </option>
            ))}
          </select>
        )}
      </div>

      <nav className="routes" aria-label="Main navigation">
        <NavLink to="/theatre">Theatre</NavLink>
        <NavLink to="/atlas">Atlas</NavLink>
        <NavLink to="/lab">Policy Lab</NavLink>
        <NavLink to="/certificates">Certificates</NavLink>
        <NavLink to="/archive">Archive</NavLink>
      </nav>

      {error && (
        <div className="alert-box" role="alert">
          {error}
        </div>
      )}

      <div id="route-view">
        <Routes>
          <Route
            path="/theatre"
            element={
              <TheatrePage
                {...{
                  s,
                  atlas,
                  role,
                  id,
                  keeper,
                  command,
                  busy,
                  at,
                  drafts,
                  onDraftChoice,
                  onSubmitDraft,
                  online,
                  events,
                }}
              />
            }
          />
          <Route
            path="/atlas"
            element={
              <AtlasPage
                {...{ atlas, atlases, api, keeper, refresh, task, busy }}
              />
            }
          />
          <Route
            path="/lab"
            element={<LabPage {...{ atlas, api, path, task, busy }} />}
          />
          <Route
            path="/certificates"
            element={<CertificatesPage {...{ api, path, task, busy }} />}
          />
          <Route
            path="/archive"
            element={
              <ArchivePage
                {...{
                  s,
                  atlas,
                  events,
                  notes,
                  bulletins,
                  interpretations,
                  keeper,
                  api,
                  path,
                  refresh,
                  task,
                  busy,
                  draftNotes,
                  annotate,
                  syncNotes,
                }}
              />
            }
          />
          <Route path="*" element={<Navigate to="/theatre" replace />} />
        </Routes>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")).render(
  <Provider store={store}>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </Provider>,
);
