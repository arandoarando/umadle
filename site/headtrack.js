import * as THREE from "three";

const { degToRad, clamp, smoothstep } = THREE.MathUtils;
const MAX_YAW = degToRad(70);
const MAX_PITCH = degToRad(40);

// Stage entries outlive outfit and size swaps. Each model has its own damped pose.
export function createHeadtracking(stageEntries, limp = () => false) {
  const settings = new WeakMap();
  const rigs = new WeakMap();
  const targetPosition = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const aim = new THREE.Quaternion();
  const angles = new THREE.Euler(0, 0, 0, "YXZ");

  function rigFor(model, poses = rigs) {
    if (!poses.has(model)) {
      const head = model.getObjectByName("Head");
      if (!head?.isBone || head.parent?.name !== "Neck") {
        poses.set(model, null);
        return null;
      }
      poses.set(model, {
        head,
        animated: new THREE.Quaternion(),
        lastHead: head.quaternion.clone(),
        look: new THREE.Quaternion(),
        weight: 0,
      });
    }
    return poses.get(model);
  }

  function stateFor(index) {
    const entries = stageEntries();
    const state = settings.get(entries[index]);
    const target = entries.indexOf(state?.target);
    return {
      headEnabled: state?.headEnabled ?? false,
      locked: state?.locked ?? false,
      target: target < 0 ? "camera" : target,
    };
  }

  function unlock(state, rig) {
    if (rig && state.held) {
      rig.look.copy(state.held);
      rig.weight = 1;
    }
    state.locked = false;
    state.held = null;
  }

  function toggle(index) {
    const entry = stageEntries()[index];
    if (!entry) return;
    const state = settings.get(entry) ?? { headEnabled: false, locked: false, target: "camera", held: null };
    state.headEnabled = !state.headEnabled;
    if (state.locked && !state.headEnabled) unlock(state, rigs.get(entry.uma));
    settings.set(entry, state);
  }

  function toggleLock(index) {
    const entry = stageEntries()[index];
    const state = settings.get(entry);
    if (!state || !state.headEnabled) return;
    const rig = entry.uma && rigFor(entry.uma);
    if (state.locked) {
      unlock(state, rig);
      return;
    }
    if (!rig) return;
    state.held = rig.lastHead.clone();
    state.locked = true;
  }

  function setTarget(index, targetIndex) {
    const entries = stageEntries();
    const state = settings.get(entries[index]);
    const target = entries[targetIndex];
    if (state?.headEnabled) {
      state.target = target?.uma && target !== entries[index] ? target : "camera";
    }
  }

  function positionOfTarget(model, camera) {
    if (!model) return camera.getWorldPosition(targetPosition);
    const rig = rigFor(model);
    if (rig) return rig.head.getWorldPosition(targetPosition);
    // The inner wrapper includes the dancer's size and canonical Tall scale.
    return model.children[0].localToWorld(targetPosition.set(0, model.userData.isTall ? 1.35 : 0.55, 0));
  }

  function updateHead(rig, target, damping) {
    let weight = 0;
    if (target) {
      const { head } = rig;
      // Both rigs face +Z with +Y up in the posed Neck's space.
      direction.copy(target);
      head.parent.worldToLocal(direction).sub(head.position);
      if (direction.lengthSq() > 1e-8) {
        const yaw = Math.atan2(direction.x, direction.z);
        const pitch = Math.atan2(direction.y, Math.hypot(direction.x, direction.z));
        // Hold a sideward glance for neighbors, then fade out toward the back.
        weight = (1 - smoothstep(Math.abs(yaw), degToRad(90), degToRad(120)))
          * (1 - smoothstep(Math.abs(pitch), degToRad(45), degToRad(75)));
        if (weight > 0) {
          angles.set(-clamp(pitch, -MAX_PITCH, MAX_PITCH), clamp(yaw, -MAX_YAW, MAX_YAW), 0);
          aim.setFromEuler(angles);
          if (rig.weight === 0) rig.look.copy(aim);
          else rig.look.slerp(aim, damping);
        }
      }
    }
    rig.weight += (weight - rig.weight) * damping;
    if (rig.weight < 0.0001) rig.weight = 0;
  }

  function render(camera, dt, draw, poses = rigs) {
    const entries = stageEntries();
    const damping = 1 - Math.exp(-12 * dt);
    const posedHeads = [];
    try {
      for (const entry of entries) {
        const state = settings.get(entry);
        const model = entry.uma;
        if (!state || !model?.visible || limp(entry)) continue;
        const { headEnabled, locked, held } = state;
        const rig = headEnabled ? rigFor(model, poses) : poses.get(model);
        if (!rig) continue;
        if (state.target !== "camera" && !entries.includes(state.target)) state.target = "camera";
        const target = !locked && damping > 0 && headEnabled
          ? positionOfTarget(state.target === "camera" ? null : state.target.uma, camera)
          : null;

        if (!locked && damping > 0) updateHead(rig, target, damping);
        const heldHead = locked ? held : null;
        if (heldHead || (!locked && rig.weight)) {
          rig.animated.copy(rig.head.quaternion);
          posedHeads.push(rig);
          if (heldHead) rig.head.quaternion.copy(heldHead);
          else rig.head.quaternion.slerp(rig.look, rig.weight);
          rig.head.updateWorldMatrix(true, true);
        }
        rig.lastHead.copy(rig.head.quaternion);
      }
      return draw();
    } finally {
      // The mixer may skip writing unchanged tracks. Restore before it runs again.
      for (const { head, animated } of posedHeads) {
        head.quaternion.copy(animated);
        head.updateWorldMatrix(true, true);
      }
    }
  }

  function exportSlots(count) {
    const entries = stageEntries();
    const out = [];
    for (let i = 0; i < Math.min(count, entries.length); i++) {
      const state = settings.get(entries[i]);
      if (!state?.headEnabled) continue;
      const target = entries.indexOf(state.target);
      const row = [i, target >= 0 && target < count && target !== i ? target : "c", state.locked ? 1 : 0];
      if (state.locked && state.held) {
        row.push(...state.held.toArray().map(n => Math.round(n * 10000) / 10000));
      }
      out.push(row);
    }
    return out;
  }

  function importSlots(rows) {
    const entries = stageEntries();
    for (const entry of entries) settings.delete(entry);
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const [i, target, locked, qx, qy, qz, qw] = row;
      if (!Number.isInteger(i) || i < 0 || i >= entries.length) continue;
      const targetEntry = Number.isInteger(target) && target >= 0 && target < entries.length && target !== i
        ? entries[target] : "camera";
      const hasQuat = !!locked && [qx, qy, qz, qw].every(Number.isFinite);
      const held = hasQuat ? new THREE.Quaternion(qx, qy, qz, qw).normalize() : null;
      settings.set(entries[i], { headEnabled: true, target: targetEntry, locked: !!held, held });
    }
  }

  // Whether any head on stage follows something or is held: when none is, render() only draws.
  function active() {
    return stageEntries().some(entry => { const s = settings.get(entry); return !!s && (s.headEnabled || s.locked); });
  }

  function createFilmRender() {
    const poses = new WeakMap();
    return (camera, dt, draw) => render(camera, dt, draw, poses);
  }

  return { stateFor, toggle, toggleLock, setTarget, render, createFilmRender, active, exportSlots, importSlots };
}
