// Studio's video tutorials (tutorials.html), by category, the most useful first. One with a `length` has its video, <id>.mp4 with its
// picture <id>.webp, in studio/tutorials/; the rest say they're coming. `v` goes up when one's filmed again.
const TUTORIALS = [
  ["First steps", [
    { id: "tour", title: "Finding your way around Studio", length: "1:00" },
    { id: "place", title: "Placing umas and props", length: "1:22", v: 2 },
    { id: "routine", title: "Creating a dance routine", length: "1:29", v: 2 },
    { id: "stages", title: "Choosing and lighting a stage", length: "1:01" },
    { id: "elements", title: "Managing multiple items", length: "0:52" },
    { id: "export", title: "Exporting a video", length: "0:48" },
    { id: "save", title: "Saving, backing up and restoring projects", length: "0:52" },
  ]],
  ["Cameras", [
    { id: "cameras", title: "Using cameras and views", length: "1:05" },
    { id: "multicam", title: "Using multiple cameras", length: "1:28" },
    { id: "camera-moves", title: "Adding ready-made camera moves", length: "0:55" },
    { id: "tracking", title: "Tracking an uma", length: "1:11" },
    { id: "shake", title: "Shaking the camera on the beat", length: "1:08" },
  ]],
  ["Animation", [
    { id: "keyframes", title: "Adding keyframes", length: "1:33" },
    { id: "walk", title: "Making an uma walk", length: "1:03" },
    { id: "pose", title: "Posing an uma", length: "0:45" },
    { id: "pose-animation", title: "Animating poses", length: "1:03" },
    { id: "curves", title: "Refining movement with keyframe curves", length: "1:00" },
    { id: "holds", title: "Holding hands and feet in place", length: "0:49" },
    { id: "ragdoll", title: "Making an uma fall with a ragdoll clip", length: "0:57", v: 2 },
    { id: "ragdoll-launch", title: "Throwing an uma with ragdoll clips", length: "1:59", v: 2 },
    { id: "capture", title: "Turning video into a move", length: "0:50" },
    { id: "picture-pose", title: "Making a pose from a picture", length: "0:37" },
    { id: "animals", title: "Tracking animals and characters in a video", length: "0:41" },
    { id: "lips", title: "Making an uma sing along", length: "0:42" },
  ]],
  ["Stage and effects", [
    { id: "effects", title: "Controlling stage effects", length: "1:11" },
    { id: "screens", title: "Placing screens on stage", length: "1:13" },
    { id: "overlays", title: "Adding picture and text overlays", length: "1:32" },
    { id: "lights", title: "Lighting the cast and stage", length: "1:20" },
    { id: "picture", title: "Adjusting colour and picture effects", length: "0:58" },
    { id: "scenery", title: "Moving parts of the stage", length: "0:47" },
    { id: "green-screen", title: "Removing a video's background colour", length: "0:56" },
  ]],
  ["Editing", [
    { id: "transitions", title: "Adding transitions between scenes", length: "0:39" },
    { id: "scenes", title: "Building a video from several scenes", length: "0:59" },
    { id: "music", title: "Working with music and tempo", length: "1:15" },
    { id: "from-free", title: "Bringing scenes from Free mode", length: "0:30" },
    { id: "shortcuts", title: "Using shortcuts, search and workspaces", length: "0:54" },
  ]],
  ["Free mode", [
    { id: "free-move", title: "Making dances from videos in Free mode", length: "0:46" },
    { id: "free-pose", title: "Posing from pictures in Free mode", length: "0:39" },
  ]],
];
const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
const card = t => {
  const from = `studio/tutorials/${t.id}`;
  const video = t.length && make("video", { src: `${from}.mp4?v=${t.v ?? 1}`, poster: `${from}.webp?v=${t.v ?? 1}`, controls: true, preload: "none", playsInline: true });
  video?.setAttribute("aria-label", t.title);
  // One at a time.
  video?.addEventListener("play", () => { for (const v of document.querySelectorAll("video")) if (v !== video) v.pause(); });
  return make("section", { className: `home-card${t.length ? "" : " soon"}`, id: t.id }, make("div", { className: "shot" }, video || make("span", { textContent: "Coming soon" })),
    make("div", { className: "words" }, make("h3", { textContent: t.title }), ...t.length ? [make("small", { textContent: t.length })] : []));
};
document.getElementById("videos").replaceChildren(...TUTORIALS.map(([name, list]) => make("section", { className: "category" }, make("h2", { textContent: name }), make("div", { className: "cards" }, ...list.map(card)))));
