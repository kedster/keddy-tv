const $ = (id) => document.getElementById(id);
let data, selected, hls;
async function load() {
  try {
    const response = await fetch("/api/guide");
    if (!response.ok) throw Error("TV service is unavailable.");
    data = await response.json();
    $("state").textContent =
      data.channels.length +
      " channels" +
      (data.updated
        ? " · Updated " + new Date(data.updated).toLocaleTimeString()
        : "");
    $("settings").hidden = !data.canConfigure;
    $("refresh").hidden = !data.canConfigure;
    if (!data.configured) {
      $("setup").hidden = !data.canConfigure;
      $("notice").textContent = data.canConfigure
        ? "Connect a playlist to populate your guide."
        : "The host needs to add a channel source.";
    } else $("notice").textContent = data.error || "";
    const group = $("group").value;
    $("group").replaceChildren(
      new Option("All groups", ""),
      ...[...new Set(data.channels.map((c) => c.group))]
        .sort()
        .map((name) => new Option(name, name)),
    );
    $("group").value = group;
    render();
  } catch (e) {
    $("state").textContent = e.message;
  }
}
function render() {
  const q = $("search").value.toLowerCase(),
    group = $("group").value,
    now = Date.now();
  const channels = data.channels.filter(
    (c) =>
      (!group || c.group === group) &&
      [c.name, ...c.programmes.map((p) => p.title)]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );
  $("channels").replaceChildren(
    ...channels.map((channel) => {
      const row = document.createElement("button");
      row.className = "channel";
      const label = document.createElement("div"),
        name = document.createElement("strong"),
        category = document.createElement("small");
      name.textContent = channel.name;
      category.textContent = channel.group;
      label.append(name, category);
      const current = channel.programmes.find(
          (p) => p.start <= now && p.end > now,
        ),
        next = channel.programmes.find((p) => p.start > now);
      const onAir = document.createElement("div"),
        title = document.createElement("strong"),
        time = document.createElement("small");
      onAir.className = "now";
      title.textContent = current?.title || "Watch live";
      time.textContent = current
        ? new Date(current.start).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }) +
          " – " +
          new Date(current.end).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "Guide information unavailable";
      onAir.append(title, time);
      if (current) {
        const progress = document.createElement("progress");
        progress.max = current.end - current.start;
        progress.value = now - current.start;
        onAir.append(progress);
        row.title = current.description;
      }
      const upcoming = document.createElement("div");
      upcoming.className = "next";
      const hint = document.createElement("small");
      hint.textContent = next
        ? "Next · " +
          new Date(next.start).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "";
      const nextTitle = document.createElement("span");
      nextTitle.textContent = next?.title || "";
      upcoming.append(hint, nextTitle);
      row.append(label, onAir, upcoming);
      row.onclick = () => play(channel);
      return row;
    }),
  );
}
function play(channel) {
  selected = channel.id;
  hls?.destroy();
  hls = null;
  const video = $("video"),
    source = "/watch/" + channel.id;
  $("playing").textContent = channel.name;
  $("player-status").textContent = "Connecting to the channel…";
  if (channel.format === "mpegts" && mpegts.isSupported()) {
    hls = mpegts.createPlayer(
      { type: "mpegts", isLive: true, url: source },
      { enableWorker: false },
    );
    hls.attachMediaElement(video);
    hls.load();
    hls.play().catch(() => {
      $("player-status").textContent = "Press play to watch.";
    });
    hls.on(mpegts.Events.ERROR, () => {
      $("player-status").textContent =
        "This device could not play the channel format.";
    });
  } else if (Hls.isSupported()) {
    hls = new Hls({ maxBufferLength: 25 });
    hls.loadSource(source);
    hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED, () =>
      video.play().catch(() => {
        $("player-status").textContent = "Press play to watch.";
      }),
    );
    hls.on(Hls.Events.ERROR, (_event, details) => {
      if (details.fatal)
        $("player-status").textContent =
          "This stream could not play. Check the source and its browser codec compatibility.";
    });
  } else {
    video.src = source;
    video.play().catch(() => {
      $("player-status").textContent = "Press play to watch.";
    });
  }
  video.onplaying = () => {
    $("player-status").textContent = "Live";
  };
  video.onerror = () => {
    $("player-status").textContent =
      "This device could not play the channel format.";
  };
}
$("search").oninput = render;
$("group").onchange = render;
$("settings").onclick = () => {
  $("setup").hidden = !$("setup").hidden;
};
$("source-form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget,
    button = form.querySelector("button");
  button.disabled = true;
  $("setup-message").textContent = "Loading playlist and guide…";
  try {
    const input = Object.fromEntries(new FormData(form));
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ynoTV-Action": "1" },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    form.reset();
    $("setup-message").textContent = "Sources saved.";
    $("setup").hidden = true;
    await load();
  } catch (e) {
    $("setup-message").textContent = e.message;
  } finally {
    button.disabled = false;
  }
};
$("refresh").onclick = async () => {
  const button = $("refresh");
  button.disabled = true;
  try {
    await fetch("/api/refresh", {
      method: "POST",
      headers: { "X-ynoTV-Action": "1" },
    });
    await load();
  } finally {
    button.disabled = false;
  }
};
void load();
setInterval(() => {
  if (!document.hidden) void load();
}, 60000);
