// Password-gated pages for Assignment 2 peer review:
//   /hw2-submissions/          every task
//   /hw2-submissions/task/     one task: file browser, report, and model-run trajectories
//   /hw2-peer-review/          a student's three assigned tasks, by SUNet ID
//
// The page data lives in data.enc, encrypted by asg2-reviews/build.py (outside this repo) with
// `openssl enc -aes-256-cbc -pbkdf2 -md sha256` (OpenSSL's "Salted__" format).
// Task files are fetched at view time from the cs329z/hw2-submissions repo on
// raw.githubusercontent.com (CORS-open), like the ProgramBench trace viewer.
// Everything from a submission is rendered with textContent, never as HTML.
(function () {
  "use strict";

  var ITERATIONS = 600000; // must match PBKDF2_ITERATIONS in build.py
  var STORAGE_KEY = "cs329z-hw2-password";
  var TEXT_LIMIT = 2 * 1024 * 1024; // larger files get a download link instead
  var OUTPUT_PREVIEW_LINES = 30;

  var root = document.getElementById("hw2-app");
  var page = root.getAttribute("data-page");
  var dataUrl = root.getAttribute("data-src");
  var taskPage = root.getAttribute("data-task-page");
  var data = null;

  // ------------------------------------------------------------ helpers

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") node.textContent = attrs[k];
      else if (k === "onclick") node.addEventListener("click", attrs[k]);
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    });
    return node;
  }

  function joinLinks(nodes) {
    var span = el("span", { class: "hw2-links" });
    nodes.filter(Boolean).forEach(function (x, i) {
      if (i) span.appendChild(document.createTextNode(" · "));
      span.appendChild(x);
    });
    return span;
  }

  function encPath(path) { return path.split("/").map(encodeURIComponent).join("/"); }
  function rawBase() { return "https://raw.githubusercontent.com/" + data.repo + "/main/"; }
  function rawUrl(id, path) { return rawBase() + "tasks/" + encodeURIComponent(id) + "/" + encPath(path); }
  function githubUrl(id, path, isDir) {
    return "https://github.com/" + data.repo + "/" + (isDir ? "tree" : "blob") + "/main/tasks/" +
      encodeURIComponent(id) + (path ? "/" + encPath(path) : "");
  }
  function zipUrl(id) { return "https://github.com/" + data.repo + "/releases/download/" + data.tag + "/" + encodeURIComponent(id) + ".zip"; }
  function taskUrl(id, extra) { return taskPage + "?id=" + encodeURIComponent(id) + (extra || ""); }

  function fmtSize(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  function taskLinks(task) {
    return joinLinks([
      el("a", { href: taskUrl(task.id), text: "View" }),
      task.has_report ? el("a", { href: taskUrl(task.id, "&file=report.pdf"), text: "Report" }) : null,
      el("a", { href: zipUrl(task.id), text: "Download (" + task.size_mb + " MB)" }),
    ]);
  }

  // ------------------------------------------------------------ decryption

  async function decrypt(b64, password) {
    var raw = Uint8Array.from(atob(b64.trim()), function (c) { return c.charCodeAt(0); });
    var salt = raw.slice(8, 16), ciphertext = raw.slice(16);
    var material = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    var bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: salt, iterations: ITERATIONS, hash: "SHA-256" }, material, 384));
    var key = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-CBC", false, ["decrypt"]);
    var plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv: bits.slice(32, 48) }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // ------------------------------------------------------------ /hw2-submissions/

  function renderSubmissions() {
    var search = el("input", { type: "search", class: "hw2-input", placeholder: "Search tasks, descriptions, keywords", "aria-label": "Search tasks" });
    var count = el("p", { class: "hw2-muted" });
    var tbody = el("tbody");
    var table = el("table", { class: "table hw2-table" }, [
      el("thead", {}, [el("tr", {}, [
        el("th", { class: "hw2-col-task", text: "Task" }), el("th", { text: "Description" }), el("th", { class: "hw2-col-assets", text: "Assets" }),
      ])]),
      tbody,
    ]);

    function draw() {
      var q = search.value.trim().toLowerCase();
      tbody.replaceChildren();
      var shown = data.tasks.filter(function (t) {
        return !q || [t.id, t.description].concat(t.keywords || []).join(" ").toLowerCase().indexOf(q) >= 0;
      });
      shown.forEach(function (t) {
        tbody.appendChild(el("tr", { id: t.id }, [
          el("td", {}, [el("a", { href: taskUrl(t.id) }, [el("strong", { text: t.id })])]),
          el("td", { text: t.description }),
          el("td", {}, [taskLinks(t)]),
        ]));
      });
      count.textContent = shown.length + " of " + data.tasks.length + " tasks";
    }

    search.addEventListener("input", draw);
    root.replaceChildren(search, count, table);
    draw();
  }

  // ------------------------------------------------------------ /hw2-peer-review/

  function renderPeerReview() {
    var byId = {};
    data.tasks.forEach(function (t) { byId[t.id] = t; });
    var input = el("input", { type: "text", class: "hw2-input", placeholder: "SUNet ID (e.g. jdoe)", "aria-label": "SUNet ID", autocomplete: "username", autocapitalize: "none", spellcheck: "false" });
    var form = el("form", { class: "hw2-form" }, [input, el("button", { type: "submit", class: "hw2-button", text: "Show my reviews" })]);
    var result = el("div");

    function show(sunet) {
      sunet = sunet.trim().toLowerCase().replace(/@stanford\.edu$/, "");
      result.replaceChildren();
      if (!sunet) return;
      var ids = data.assignments[sunet];
      if (!ids) {
        result.appendChild(el("p", { class: "hw2-error", text: "No assignments found for “" + sunet + "”. Check the spelling, or contact the course staff if you submitted a task." }));
        return;
      }
      result.appendChild(el("h3", { text: "Assigned tasks for " + sunet }));
      var tbody = el("tbody");
      ids.forEach(function (id, i) {
        var t = byId[id];
        tbody.appendChild(el("tr", {}, [
          el("td", { class: "hw2-nowrap", text: String(i + 1) }),
          el("td", {}, [el("a", { href: taskUrl(t.id) }, [el("strong", { text: t.id })])]),
          el("td", { text: t.description }),
          el("td", {}, [taskLinks(t)]),
        ]));
      });
      result.appendChild(el("table", { class: "table hw2-table" }, [
        el("thead", {}, [el("tr", {}, [
          el("th", { class: "hw2-col-num", text: "#" }), el("th", { class: "hw2-col-task", text: "Task" }),
          el("th", { text: "Description" }), el("th", { class: "hw2-col-assets", text: "Assets" }),
        ])]),
        tbody,
      ]));
      history.replaceState(null, "", "?sunet=" + encodeURIComponent(sunet));
    }

    form.addEventListener("submit", function (e) { e.preventDefault(); show(input.value); });
    root.replaceChildren(form, result);
    var initial = new URLSearchParams(location.search).get("sunet");
    if (initial) { input.value = initial; show(initial); }
  }

  // ------------------------------------------------------------ /hw2-submissions/task/

  var IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp" };
  var BINARY_EXT = /\.(zip|tar|gz|tgz|xz|bz2|zst|7z|whl|pyc|so|o|a|dylib|dll|exe|bin|class|jar|sqlite|db|parquet|feather|arrow|npy|npz|pkl|pickle|pt|pth|ckpt|safetensors|onnx|h5|hdf5|mp3|mp4|wav|mov|avi|mkv|webm|ogg|flac|ttf|otf|woff2?|ico|stl|blend|glb|xlsx?|docx?|pptx?|dcm|nii)$/i;

  function ext(path) { var m = /\.([^./]+)$/.exec(path); return m ? m[1].toLowerCase() : ""; }

  function buildTree(files) {
    var tree = { dirs: {}, files: [] };
    files.forEach(function (f) {
      var parts = f[0].split("/"), node = tree;
      for (var i = 0; i < parts.length - 1; i++) {
        node = node.dirs[parts[i]] || (node.dirs[parts[i]] = { dirs: {}, files: [] });
      }
      node.files.push({ name: parts[parts.length - 1], path: f[0], size: f[1] });
    });
    return tree;
  }

  function renderTask() {
    var params = new URLSearchParams(location.search);
    var id = params.get("id");
    var task = data.tasks.filter(function (t) { return t.id === id; })[0];
    if (!task) {
      root.replaceChildren(el("p", { class: "hw2-error", text: "Unknown task “" + (id || "") + "”." }), el("p", {}, [el("a", { href: "../", text: "All tasks" })]));
      return;
    }
    document.title = task.id + " | CS329Z Assignment 2";

    var header = el("div", { class: "hw2-task-header" }, [
      el("p", { class: "hw2-muted" }, [el("a", { href: "../", text: "← All tasks" })]),
      el("h2", { text: task.id }),
      el("p", { text: task.description }),
      joinLinks([
        el("a", { href: zipUrl(task.id), text: "Download zip (" + task.size_mb + " MB)" }),
        el("a", { href: githubUrl(task.id, "", true), target: "_blank", rel: "noopener", text: "View on GitHub" }),
      ]),
    ]);
    var tabs = el("div", { class: "hw2-tabs", role: "tablist" });
    var body = el("div", { class: "hw2-task-body" }, [el("p", { class: "hw2-muted", text: "Loading file list…" })]);
    root.replaceChildren(header, tabs, body);

    fetch(rawBase() + "manifests/" + encodeURIComponent(task.id) + ".json")
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (manifest) { setupTask(task, manifest, tabs, body, params); })
      .catch(function (err) {
        body.replaceChildren(el("p", { class: "hw2-error", text: "Could not load this task's files (" + err.message + "). Try the download link above." }));
      });
  }

  function setupTask(task, manifest, tabs, body, params) {
    var sizes = {};
    manifest.files.forEach(function (f) { sizes[f[0]] = f[1]; });
    var filesPanel = el("div", { class: "hw2-files" });
    var runsPanel = el("div", { class: "hw2-runs" });
    var tabButtons = {};

    function select(name) {
      Object.keys(tabButtons).forEach(function (k) { tabButtons[k].classList.toggle("is-active", k === name); });
      filesPanel.hidden = name !== "files";
      runsPanel.hidden = name !== "runs";
    }
    [["files", "Files"], ["runs", "Model runs (" + manifest.trials.length + ")"]].forEach(function (t) {
      tabButtons[t[0]] = el("button", { type: "button", class: "hw2-tab", text: t[1], onclick: function () {
        select(t[0]);
        if (t[0] === "runs" && manifest.trials.length) openRun(activeRun < 0 ? 0 : activeRun);
        else if (t[0] === "files") setQuery({ run: null, file: currentPath });
      } });
      tabs.appendChild(tabButtons[t[0]]);
    });
    body.replaceChildren(filesPanel, runsPanel);

    // Files tab: tree on the left, viewer on the right.
    var viewer = el("div", { class: "hw2-viewer" });
    var treeBox = el("div", { class: "hw2-tree" });
    var current = null, currentPath = null, activeRun = -1;
    filesPanel.replaceChildren(treeBox, viewer);

    function openFile(path, link) {
      if (current) current.classList.remove("is-selected");
      current = link || treeBox.querySelector('[data-path="' + CSS.escape(path) + '"]');
      if (current) current.classList.add("is-selected");
      currentPath = path;
      showFile(task, path, sizes[path], viewer);
      setQuery({ file: path, run: null });
    }

    function drawDir(node, prefix, depth) {
      var ul = el("ul");
      Object.keys(node.dirs).sort().forEach(function (name) {
        var path = prefix + name;
        var open = depth === 0 ? name !== "artifacts" : false;
        var wanted = params.get("file");
        if (wanted && wanted.indexOf(path + "/") === 0) open = true;
        var children = null;
        var li = el("li", { class: "hw2-dir" + (open ? " is-open" : "") });
        var label = el("button", { type: "button", class: "hw2-tree-dir", text: name + "/" , onclick: function () {
          if (!children) { children = drawDir(node.dirs[name], path + "/", depth + 1); li.appendChild(children); }
          li.classList.toggle("is-open");
        } });
        li.appendChild(label);
        if (open) { children = drawDir(node.dirs[name], path + "/", depth + 1); li.appendChild(children); }
        ul.appendChild(li);
      });
      node.files.sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (f) {
        var link = el("button", { type: "button", class: "hw2-tree-file", "data-path": f.path, title: f.path + " (" + fmtSize(f.size) + ")" }, [f.name]);
        link.addEventListener("click", function () { openFile(f.path, link); });
        ul.appendChild(el("li", {}, [link]));
      });
      return ul;
    }
    treeBox.appendChild(drawDir(buildTree(manifest.files), "", 0));

    // Model runs tab.
    var runList = el("div", { class: "hw2-run-list" });
    var runView = el("div", { class: "hw2-run-view" });
    runsPanel.replaceChildren(runList, runView);
    var runButtons = [];
    manifest.trials.forEach(function (trial, i) {
      var passed = trial.reward !== null && trial.reward >= 1;
      var b = el("button", { type: "button", class: "hw2-run-btn" }, [
        el("span", { text: "Run " + (i + 1) }),
        el("span", { class: passed ? "hw2-pass" : "hw2-fail", text: trial.reward === null ? "no reward" : "reward " + trial.reward }),
      ]);
      b.addEventListener("click", function () { openRun(i); });
      runButtons.push(b);
      runList.appendChild(b);
    });
    if (!manifest.trials.length) runList.appendChild(el("p", { class: "hw2-muted", text: "No Gemini job found in artifacts/." }));

    function openRun(i) {
      runButtons.forEach(function (b, j) { b.classList.toggle("is-active", i === j); });
      if (i !== activeRun) showRun(task, manifest.trials[i], sizes, runView);
      activeRun = i;
      setQuery({ run: String(i + 1), file: null });
    }

    var run = parseInt(params.get("run"), 10);
    if (run >= 1 && run <= manifest.trials.length) { select("runs"); openRun(run - 1); }
    else {
      select("files");
      var start = params.get("file");
      if (!start || !(start in sizes)) start = "instruction.md" in sizes ? "instruction.md" : manifest.files[0] && manifest.files[0][0];
      if (start) openFile(start);
    }
  }

  function setQuery(changes) {
    var params = new URLSearchParams(location.search);
    Object.keys(changes).forEach(function (k) {
      if (changes[k] === null) params.delete(k); else params.set(k, changes[k]);
    });
    history.replaceState(null, "", "?" + params.toString().replace(/%2F/g, "/"));
  }

  function fileHeader(task, path, size) {
    return el("div", { class: "hw2-viewer-head" }, [
      el("code", { text: path }),
      el("span", { class: "hw2-muted", text: " " + fmtSize(size) + " " }),
      joinLinks([
        el("a", { href: rawUrl(task.id, path), target: "_blank", rel: "noopener", text: "Raw" }),
        el("a", { href: githubUrl(task.id, path, false), target: "_blank", rel: "noopener", text: "GitHub" }),
      ]),
    ]);
  }

  var fileToken = 0, runToken = 0;
  async function showFile(task, path, size, viewer) {
    var token = ++fileToken;
    var head = fileHeader(task, path, size);
    var content = el("div", { class: "hw2-viewer-body" }, [el("p", { class: "hw2-muted", text: "Loading…" })]);
    viewer.replaceChildren(head, content);
    var e = ext(path);
    try {
      if (e === "pdf" || IMAGE_TYPES[e]) {
        var buf = await (await fetchOk(rawUrl(task.id, path))).arrayBuffer();
        if (token !== fileToken) return;
        var url = URL.createObjectURL(new Blob([buf], { type: e === "pdf" ? "application/pdf" : IMAGE_TYPES[e] }));
        content.replaceChildren(e === "pdf"
          ? el("iframe", { class: "hw2-pdf", src: url, title: path })
          : el("img", { class: "hw2-image", src: url, alt: path }));
        return;
      }
      if (BINARY_EXT.test(path) || size > TEXT_LIMIT) {
        content.replaceChildren(el("p", { class: "hw2-muted", text: size > TEXT_LIMIT
          ? "This file is too large to show here. Use the Raw link or the task zip."
          : "Binary file. Use the Raw link or the task zip." }));
        return;
      }
      var bytes = new Uint8Array(await (await fetchOk(rawUrl(task.id, path))).arrayBuffer());
      if (token !== fileToken) return;
      if (bytes.slice(0, 8000).indexOf(0) >= 0) {
        content.replaceChildren(el("p", { class: "hw2-muted", text: "Binary file. Use the Raw link or the task zip." }));
        return;
      }
      var text = new TextDecoder().decode(bytes);
      if (e === "json" && text.length < 500000) {
        try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (err) { /* show as is */ }
      }
      content.replaceChildren(el("pre", { class: "hw2-code", text: text }));
    } catch (err) {
      if (token === fileToken) content.replaceChildren(el("p", { class: "hw2-error", text: "Could not load this file (" + err.message + ")." }));
    }
  }

  function fetchOk(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r; });
  }

  // ------------------------------------------------------------ trajectories (Harbor ATIF)

  function messageText(m) {
    if (m === null || m === undefined) return "";
    if (typeof m === "string") return m;
    if (Array.isArray(m)) return m.map(function (p) { return typeof p === "string" ? p : (p.text || p.content || ""); }).join("\n");
    return m.text || JSON.stringify(m, null, 2);
  }

  function parseObservation(content) {
    content = messageText(content);
    try {
      var o = JSON.parse(content);
      if (o && typeof o === "object" && "output" in o) return { returncode: o.returncode, output: String(o.output) };
    } catch (err) { /* not JSON */ }
    var rc = /<returncode>\s*(-?\d+)\s*<\/returncode>/.exec(content);
    var out = /<output>([\s\S]*?)<\/output>/.exec(content);
    if (rc || out) return { returncode: rc ? Number(rc[1]) : undefined, output: out ? out[1] : content };
    return { returncode: undefined, output: content };
  }

  function collapsible(text, cls, lines) {
    var all = text.split("\n");
    var pre = el("pre", { class: cls, text: all.length > lines ? all.slice(0, lines).join("\n") : text });
    if (all.length <= lines) return pre;
    var more = el("button", { type: "button", class: "hw2-more", text: "Show all " + all.length + " lines" });
    var expanded = false;
    more.addEventListener("click", function () {
      expanded = !expanded;
      pre.textContent = expanded ? text : all.slice(0, lines).join("\n");
      more.textContent = expanded ? "Show less" : "Show all " + all.length + " lines";
    });
    return el("div", {}, [pre, more]);
  }

  async function showRun(task, trial, sizes, view) {
    var token = ++runToken;
    var trajPath = trial.path + "/agent/trajectory.json";
    var verifierFiles = Object.keys(sizes).filter(function (p) {
      return p.indexOf(trial.path + "/verifier/") === 0 && /\.(txt|log|json)$/.test(p) && sizes[p] < 200000;
    }).sort(function (a, b) { return (/test-stdout/.test(b) - /test-stdout/.test(a)); });
    var head = el("div", { class: "hw2-viewer-head" }, [
      el("code", { text: trial.path.split("/").pop() }),
      el("span", { class: "hw2-muted", text: " reward " + (trial.reward === null ? "—" : trial.reward) + (trial.exception ? " · ended with " + trial.exception : "") + " " }),
      joinLinks([el("a", { href: githubUrl(task.id, trial.path, true), target: "_blank", rel: "noopener", text: "All files on GitHub" })]),
    ]);
    var steps = el("div", { class: "hw2-steps" }, [el("p", { class: "hw2-muted", text: "Loading trajectory…" })]);
    var verifier = el("details", { class: "hw2-verifier" }, [el("summary", { text: "Verifier output" })]);
    view.replaceChildren(head, verifierFiles.length ? verifier : null, steps);

    if (verifierFiles.length) {
      verifier.addEventListener("toggle", async function load() {
        verifier.removeEventListener("toggle", load);
        for (var i = 0; i < verifierFiles.length; i++) {
          try {
            var t = await (await fetchOk(rawUrl(task.id, verifierFiles[i]))).text();
            verifier.appendChild(el("p", {}, [el("code", { text: verifierFiles[i].split("/verifier/")[1] })]));
            verifier.appendChild(collapsible(t, "hw2-code", 60));
          } catch (err) { /* skip */ }
        }
      });
    }

    if (!(trajPath in sizes)) {
      steps.replaceChildren(el("p", { class: "hw2-muted", text: "This run has no agent/trajectory.json." }));
      return;
    }
    if (sizes[trajPath] > 15 * 1024 * 1024) {
      steps.replaceChildren(el("p", { class: "hw2-muted", text: "This trajectory is too large to show here; open it from the task zip." }));
      return;
    }
    var traj;
    try { traj = await (await fetchOk(rawUrl(task.id, trajPath))).json(); }
    catch (err) {
      if (token === runToken) steps.replaceChildren(el("p", { class: "hw2-error", text: "Could not load the trajectory (" + err.message + ")." }));
      return;
    }
    if (token !== runToken) return;

    var list = traj.steps || [];
    var metrics = traj.final_metrics || {};
    var summary = [list.length + " steps"];
    if (metrics.total_cost_usd) summary.push("$" + Number(metrics.total_cost_usd).toFixed(2));
    if (metrics.total_prompt_tokens) summary.push(Math.round(metrics.total_prompt_tokens / 1000) + "k prompt tokens");
    var out = [el("p", { class: "hw2-muted", text: summary.join(" · ") })];

    list.forEach(function (step, i) {
      var source = step.source || "?";
      var card = el("div", { class: "hw2-step hw2-step-" + source });
      card.appendChild(el("div", { class: "hw2-step-head", text: "#" + (step.step_id || i + 1) + " " + source }));
      var msg = messageText(step.message);
      if (source !== "agent") {
        var d = el("details", {}, [el("summary", { text: source === "system" ? "System prompt" : "Task prompt" }), el("pre", { class: "hw2-prose", text: msg })]);
        if (source === "user" && i <= 1) d.open = false;
        card.appendChild(d);
      } else {
        var reasoning = messageText(step.reasoning_content);
        if (msg) card.appendChild(el("pre", { class: "hw2-prose", text: msg }));
        if (reasoning && reasoning !== msg) {
          card.appendChild(el("details", {}, [el("summary", { text: "Reasoning" }), el("pre", { class: "hw2-prose", text: reasoning })]));
        }
        (step.tool_calls || []).forEach(function (call) {
          var args = call.arguments || {};
          var cmd = typeof args === "string" ? args : (args.command || JSON.stringify(args, null, 2));
          card.appendChild(el("pre", { class: "hw2-cmd", text: cmd }));
        });
        ((step.observation || {}).results || []).forEach(function (r) {
          var o = parseObservation(r.content);
          if (o.returncode !== undefined) card.appendChild(el("div", { class: "hw2-muted", text: "exit " + o.returncode }));
          card.appendChild(collapsible(o.output, "hw2-code hw2-output", OUTPUT_PREVIEW_LINES));
        });
      }
      out.push(card);
    });
    steps.replaceChildren.apply(steps, out);
  }

  // ------------------------------------------------------------ password gate

  var RENDER = { "submissions": renderSubmissions, "peer-review": renderPeerReview, "task": renderTask };

  // Resolves only if the password is right; rendering happens after, so a
  // rendering bug is never reported as a wrong password.
  async function unlock(password, blob) {
    data = await decrypt(blob, password);
    try { localStorage.setItem(STORAGE_KEY, password); } catch (e) { /* private mode */ }
  }

  function showGate(blob) {
    var input = el("input", { type: "password", class: "hw2-input", placeholder: "Password", "aria-label": "Password", autocomplete: "current-password" });
    var button = el("button", { type: "submit", class: "hw2-button", text: "Unlock" });
    var error = el("p", { class: "hw2-error" });
    var form = el("form", { class: "hw2-form" }, [input, button]);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      button.disabled = true;
      button.textContent = "Checking…";
      try {
        await unlock(input.value, blob);
      } catch (err) {
        button.disabled = false;
        button.textContent = "Unlock";
        error.textContent = "Incorrect password.";
        input.select();
        return;
      }
      RENDER[page]();
    });
    root.replaceChildren(el("p", { text: "This page is for CS329Z students. Enter the password announced on Ed." }), form, error);
    input.focus();
  }

  async function start() {
    if (!window.crypto || !crypto.subtle) {
      root.replaceChildren(el("p", { class: "hw2-error", text: "This page needs a modern browser over HTTPS." }));
      return;
    }
    var response = await fetch(dataUrl, { cache: "no-cache" });
    if (!response.ok) {
      root.replaceChildren(el("p", { class: "hw2-error", text: "Could not load the page data." }));
      return;
    }
    var blob = await response.text();
    var saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (e) { /* private mode */ }
    if (saved) {
      root.replaceChildren(el("p", { class: "hw2-muted", text: "Loading…" }));
      try { await unlock(saved, blob); } catch (e) {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e2) { /* ignore */ }
        showGate(blob);
        return;
      }
      RENDER[page]();
      return;
    }
    showGate(blob);
  }

  start();
})();
