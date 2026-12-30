const ID = "dnd5e-tuskul-compendium";

function languages() {
  Object.assign(CONFIG.DND5E.languages.standard.children, {
    tusaks:"Сакелийский", tuiro:"Ирохийский", tukau:"Каулитский", tuibr:"Ибрис",
    tuter:"Терус", tuhos:"Хосит", tuske:"Скелорский", tunight:"Язык Кошмаров",
    tuelem:"Элементальный (понимание)", tudream:"Язык Кошмаров (понимание)", tusky:"Небесный (понимание)"
  });
}
Hooks.once("init", languages);

function feature(actor, key) {
  return actor?.items?.find(i => i.system.identifier === "tuskul-" + key);
}
const heavy = actor => actor.itemTypes.equipment.find(i => i.system.equipped && i.system.type.value === "heavy");
Hooks.on("applyActiveEffect", (actor, change) => {
  if (change.key === `flags.${ID}.tuskulWings` && !heavy(actor)) {
    const m = actor.system.attributes.movement;
    m.fly = Math.max(m.fly ?? 0, 30);
  }
  if (change.key === `flags.${ID}.tuskulCharm`) {
    for (const spell of actor.itemTypes.spell) {
      if (spell.system.school !== "enc") continue;
      for (const act of spell.system.activities) {
        if (act.save) act.save.dc.bonus = (act.save.dc.bonus || "0") + " + 1";
      }
    }
  }
});

Hooks.on("dnd5e.preRollSkill", config => {
  const {subject:actor, skill} = config;
  if (skill === "ste" && config.disadvantage && feature(actor,"wardrobe") && /ирох|irokh|iroh/i.test(heavy(actor)?.name ?? "")) {
    config.disadvantage = false;
  }
  if (["per","dec"].includes(skill) && feature(actor,"uncanny")) {
    const targets = Array.from(game.user.targets, t => t.actor).filter(Boolean);
    if (!targets.length) return ui.notifications.info("Пугающее естество. Укажите цель для автоматического штрафа −2.");
    if (targets.every(t => t.system.details.type?.value !== "celestial" && !feature(t,"celestial") && !feature(t,"sacrifice"))) {
      config.rolls[0].parts = [...(config.rolls[0].parts ?? []), "-2"];
    }
  }
  if (skill === "prc" && feature(actor,"sun")) ui.notifications.info("На прямом солнце выберите помеху для проверки зрения.");
});
Hooks.on("dnd5e.preRollAttack", config => {
  if (feature(config.subject?.actor,"sun")) ui.notifications.info("На прямом солнце выберите помеху для атаки.");
});
Hooks.on("dnd5e.preRollSavingThrow", config => {
  const actor = config.subject;
  const msg = config.event?.target?.closest?.("[data-message-id]")?.dataset.messageId;
  const midi = config.midiOptions;
  const source = config.item ?? config.activity?.item ?? config.source?.item
    ?? (msg && game.messages.get(msg)?.getAssociatedItem?.())
    ?? (midi?.saveItemUuid && fromUuidSync(midi.saveItemUuid));
  if (config.ability === "cha" && (config.magical || midi?.isMagicSave || source?.type === "spell")
      && feature(actor,"ancient")) config.advantage = true;
  const conditions = new Set([config.condition]);
  if ((config.condition === "poisoned" || config.damageType === "poison")
      && feature(actor,"poison")) config.advantage = true;
  for (const effect of source?.effects ?? []) for (const status of effect.statuses) conditions.add(status);
  if (!conditions.has("frightened") && !conditions.has("charmed")
      && !/^(fear|charm person|charm monster|cause fear|frightful presence|страх|ужас|приворот гуманоида|дружба с животными|animal friendship|очарование личности)$/i.test(source?.name?.split(" / ").at(-1))) return;
  if (feature(actor,"wool")) config.advantage = true;
  else if (canvas.ready && actor.getActiveTokens().some(token => canvas.tokens.placeables.some(t =>
    feature(t.actor,"wool") && canvas.grid.measurePath([token.center,t.center]).distance <= 10))) config.advantage = true;
});

// Ресурс хранится на наследии. Меняются только заклинания, выданные этим экземпляром.
const pending = new WeakMap();
function syncKeeper(actor, reroll = false) {
  if (!actor || !actor.isOwner) return;
  const previous = pending.get(actor) ?? Promise.resolve();
  const task = previous.then(() => applyKeeper(actor, reroll)).catch(error => {
    console.error(ID, error);
    ui.notifications.error("Не удалось обновить заклинания Берегущего. Проверьте доступ к компендиуму Tuskul.");
  });
  pending.set(actor, task);
  return task;
}

async function applyKeeper(actor, reroll) {
  const keeper = feature(actor, "keeper");
  const owned = actor.items.filter(i => i.type === "spell" && i.flags[ID]?.keeperId);
  if (!keeper) {
    if (owned.length) await actor.deleteEmbeddedDocuments("Item", owned.map(i => i.id));
    return;
  }

  const state = keeper.flags[ID];
  const roll = reroll || !state.path ? await new Roll("1d4").evaluate() : null;
  const path = roll ? (roll.total <= 2 ? "heal" : "harm") : state.path;
  const label = path === "heal" ? "Исцеление" : "Кара";
  const level = actor.system.details.level;
  const wanted = state.spells[path].slice(0, level >= 5 ? 2 : level >= 3 ? 1 : 0);
  const missing = new Set(wanted);
  const remove = [];
  for (const spell of owned) {
    const flags = spell.flags[ID];
    if (flags.keeperId !== keeper.id || !missing.delete(flags.source)) remove.push(spell.id);
  }

  const add = await Promise.all([...missing].map(async source => {
    const spell = (await fromUuid(source)).toObject();
    delete spell._id;
    spell.folder = null;
    spell.flags = { [ID]: { keeperId: keeper.id, source } };
    spell.system.sourceItem = "feat:" + keeper.system.identifier;
    for (const activity of Object.values(spell.system.activities)) {
      for (const target of activity.consumption.targets) {
        if (target.type === "itemUses") target.target = keeper.id;
      }
    }
    return spell;
  }));
  if (add.length) await actor.createEmbeddedDocuments("Item", add);
  if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove);
  if (!roll) return;
  await keeper.update({[`flags.${ID}.path`]: path, name: "Наследие Берегущего (" + label + ")"});
  await roll.toMessage({speaker: ChatMessage.getSpeaker({actor}), flavor: "Наследие Берегущего. " + label});
}

Hooks.on("dnd5e.restCompleted", (actor, result) => {
  if (result.longRest && feature(actor, "keeper")) return syncKeeper(actor, true);
});
Hooks.on("dnd5e.advancementManagerComplete", manager => syncKeeper(manager.actor));
function onItemChange(item, options, userId) {
  if (userId !== game.user.id || options.isAdvancement) return;
  if (item.system.identifier === "tuskul-keeper" || item.type === "class") return syncKeeper(item.actor);
}
Hooks.on("createItem", onItemChange);
Hooks.on("deleteItem", onItemChange);
Hooks.on("updateItem", (item, changes, options, userId) => {
  if (changes.system?.levels !== undefined) return onItemChange(item, options, userId);
});

async function markDreamer(actor, item) {
  const dayEnd = (Math.floor(game.time.worldTime / 86400) + 1) * 86400;
  const existing = actor.effects.find(e => e.flags[ID]?.dreamer);
  const data = {
    name: "Сновидец. Неудачное погружение", img: item.img, origin: item.uuid,
    description: "<p>До конца дня. Мастер учитывает одну степень истощения и потерю преимуществ продолжительного отдыха.</p>",
    duration: {startTime: game.time.worldTime, seconds: dayEnd - game.time.worldTime},
    flags: {[ID]: {dreamer: true}}
  };
  if (existing) return existing.update(data);
  return actor.createEmbeddedDocuments("ActiveEffect", [data]);
}

Hooks.on("dnd5e.postUseActivity", async activity => {
  const {item,actor} = activity;
  switch (item.system.identifier) {
    case "tuskul-keeper":
      await syncKeeper(actor, true);
      break;
    case "tuskul-eloquence": {
      const skill = {Убеждение:"per", Обман:"dec", Запугивание:"itm"}[activity.name];
      if (skill) await actor.rollSkill({skill});
      break;
    }
    case "tuskul-sprint":
      await actor.createEmbeddedDocuments("ActiveEffect", [{
        name:item.name, img:item.img, origin:item.uuid, duration:{seconds:60,rounds:10},
        changes:[{key:"system.attributes.movement.walk",mode:5,value:"55",priority:50}],
        flags:{[ID]:{tuskulSprint:true}}
      }]);
      break;
    case "tuskul-sight":
      await actor.rollSkill({skill:"prc",target:15});
      break;
    case "tuskul-dreamer": {
      const dc = await foundry.applications.api.DialogV2.prompt({window:{title:"Сновидец"},content:'<label>Сложность по решению мастера <input name="dc" type="number" min="1" required></label>',
        ok:{callback:(_,button)=>Number(button.form.elements.dc.value)}, rejectClose:false});
      if (!dc) return;
      for (const ability of ["cha","wis"]) {
        const [roll] = await actor.rollAbilityCheck({ability,target:dc}) ?? [];
        if (!roll) return;
        if (roll.total < dc) {
          await markDreamer(actor, item);
          break;
        }
      }
    }
  }
});

function expireEffects() {
  if (game.modules.get("times-up")?.active || !game.users.activeGM?.isSelf) return;
  const actors = new Set(game.actors);
  for (const token of canvas.tokens?.placeables ?? []) if (token.actor) actors.add(token.actor);
  for (const actor of actors) {
    for (const effect of actor.effects) {
      const flags = effect.flags[ID];
      if ((flags?.tuskulSprint || flags?.dreamer) && effect.duration.remaining <= 0) effect.delete();
    }
  }
}
Hooks.on("updateWorldTime", expireEffects);
Hooks.on("updateCombat", expireEffects);
Hooks.on("ready", expireEffects);
