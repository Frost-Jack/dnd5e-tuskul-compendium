import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { items, folders } = JSON.parse(readFileSync("data/tuskul.json"));
const { id, packs } = JSON.parse(readFileSync("module.json"));
const prefix = `Compendium.${id}.${packs[0].name}.Item.`;
const lookup = new Map(items.map(item => [prefix + item._id, item]));
const get = key => structuredClone(items.find(item => item.system.identifier === "tuskul-" + key));
const advancements = key => Object.values(get(key).system.advancement);
const hooks = {};
globalThis.Hooks = { on: (key, fn) => hooks[key] = fn, once: (key, fn) => hooks[key] = fn };
globalThis.CONFIG = { DND5E: { languages: { standard: { children: {} } } } };
globalThis.game = { time: { worldTime: 123 }, user: { id: "player" } };
globalThis.fromUuid = async uuid => ({ toObject: () => structuredClone(lookup.get(uuid)) });
await import("../scripts/module.js");
hooks.init();

test("Коллекция автономна, ссылки и эффекты разрешаются", () => {
  assert.equal(lookup.size, 111);
  assert.equal(items.filter(i => i.type === "race").length, 20);
  assert.equal(items.filter(i => i.type === "spell").length, 34);
  assert.equal(new Set(items.map(i => i.system.identifier)).size, items.length);
  const languages = CONFIG.DND5E.languages.standard.children;
  assert.equal(Object.keys(languages).length, 11);
  const json = JSON.stringify(items);
  assert.doesNotMatch(json, /laaru|world\.|twoschool|@Compendium|tuscul|modules\/|systems\//i);
  for (const [, uuid] of json.matchAll(/(Compendium\.[\w.-]+)/g)) assert.ok(lookup.has(uuid), uuid);
  for (const [, key] of json.matchAll(/languages:standard:(tu\w+)/g)) assert.ok(languages[key], key);
  for (const doc of [...folders, ...items]) {
    assert.match(doc._id, /^[a-zA-Z0-9]{16}$/);
    if (doc.folder) assert.ok(folders.some(f => f._id === doc.folder));
  }
  for (const i of items) {
    assert.match(i.img, /^icons\//);
    for (const a of Object.values(i.system.activities ?? {})) {
      for (const e of a.effects ?? []) assert.ok(i.effects.some(f => f._id === e._id));
    }
    for (const a of Object.values(i.system.advancement ?? {})) {
      if (!["ItemGrant","ItemChoice"].includes(a.type)) continue;
      for (const ref of a.configuration.items ?? a.configuration.pool) {
        const linked = lookup.get(ref.uuid);
        assert.ok(linked, ref.uuid);
        if (a.type === "ItemChoice") assert.equal(linked.type, a.configuration.type);
        if (linked.type !== "spell") continue;
        assert.equal(a.configuration.spell.method, "innate");
        if (a.level > 0) {
          assert.equal(a.configuration.spell.uses.max, "1");
          assert.equal(a.configuration.spell.uses.per, "lr");
          assert.ok(Object.values(linked.system.activities).some(act => act.consumption.spellSlot));
        }
      }
    }
  }
});

test("Поправки к расам, уровни магии и предыстория", () => {
  const asi = key => advancements(key).filter(a => a.type === "AbilityScoreImprovement");
  assert.deepEqual(asi("winged")[0].configuration.fixed, { cha: 1, dex: 2 });
  assert.deepEqual(asi("skel").map(a => a.configuration.points), [1,1]);
  const grants = advancements("angel-guard").flatMap(a => a.configuration.grants ?? []);
  assert.ok(grants.includes("dv:necrotic") && !grants.includes("dr:necrotic"));
  for (const key of ["hex","dissonant-whispers","comprehend-languages"]) assert.equal(get(key).system.level, 1);
  for (const key of ["clawdark","clawlight"]) {
    assert.equal(Object.values(get(key).system.activities)[0].damage.parts[0].scaling.number, 1);
  }
  assert.equal(advancements("grass").filter(a => a.type === "ItemChoice").length, 2);
  assert.ok(advancements("grass").some(a => a.configuration.items?.some(i => i.uuid === prefix + get("dreamer")._id)));
});

test("Берегущий меняет направление, сохраняет запас и чужие заклинания", async () => {
  const rolls = [1,2,3,4,1];
  globalThis.Roll = class {
    constructor(formula) { assert.equal(formula, "1d4"); }
    evaluate() { this.total = rolls.shift(); return this; }
    toMessage() {}
  };
  globalThis.ChatMessage = { getSpeaker() {} };
  const keeper = { ...get("keeper"), id: "keeper", async update(changes) {
    this.flags[id].path = changes["flags." + id + ".path"];
    this.name = changes.name;
  }};
  keeper.system.uses.spent = 1;
  const other = { ...get("k-healing-word"), id: "other", flags: {} };
  let n = 0;
  const actor = {
    isOwner: true, items: [keeper, other], system: { details: { level: 1 } },
    createEmbeddedDocuments(type, data) {
      assert.equal(type, "Item");
      this.items.push(...data.map(x => ({ ...x, id: ++n })));
    },
    deleteEmbeddedDocuments(type, ids) {
      this.items = this.items.filter(x => !ids.includes(x.id));
    }
  };
  const sync = () => hooks["dnd5e.advancementManagerComplete"]({actor});
  const use = () => hooks["dnd5e.postUseActivity"]({actor, item: keeper});
  const known = () => actor.items.filter(i => i.flags[id]?.keeperId).map(i => i.system.identifier);
  await sync();
  assert.deepEqual(known(), []);
  actor.system.details.level = 3;
  await sync();
  assert.deepEqual(known(), ["tuskul-k-healing-word"]);
  actor.system.details.level = 5;
  await sync();
  await use();
  assert.equal(n, 2);
  assert.deepEqual(known(), ["tuskul-k-healing-word","tuskul-k-lesser-restoration"]);
  await use();
  assert.deepEqual(known(), ["tuskul-k-inflict-wounds","tuskul-k-flame-blade"]);
  for (const spell of actor.items.slice(2)) {
    const targets = Object.values(spell.system.activities).flatMap(a => a.consumption.targets);
    assert.deepEqual(targets.map(t => t.target), [keeper.id]);
    assert.equal(spell.system.ability, "cha");
  }
  await use();
  assert.equal(n, 4);
  assert.equal(keeper.system.uses.spent, 1);
  await hooks["dnd5e.restCompleted"](actor,{longRest:false});
  assert.equal(rolls.length, 1);
  await hooks["dnd5e.restCompleted"](actor,{longRest:true});
  assert.equal(keeper.flags[id].path, "heal");
  actor.system.details.level = 4;
  await sync();
  assert.deepEqual(known(), ["tuskul-k-healing-word"]);
  actor.items.shift();
  await sync();
  assert.deepEqual(actor.items, [other]);
});

test("Сновидец создаёт только один эффект и не отменяет отдых", async () => {
  globalThis.foundry = { applications: { api: { DialogV2: { prompt: async () => 15 } } } };
  const totals = [16,17,16,5,4];
  const actor = {
    effects: [],
    rollAbilityCheck: async () => [{total: totals.shift()}],
    createEmbeddedDocuments(type, [data]) {
      assert.equal(type, "ActiveEffect");
      this.effects.push({ ...data, update: changes => Object.assign(data, changes) });
    }
  };
  const use = () => hooks["dnd5e.postUseActivity"]({actor, item:get("dreamer")});
  await use();
  assert.equal(actor.effects.length, 0);
  await use();
  await use();
  assert.equal(actor.effects.length, 1);
  assert.equal(actor.effects[0].duration.seconds, 86400 - game.time.worldTime);
  assert.equal(hooks["dnd5e.preLongRest"], undefined);
});
