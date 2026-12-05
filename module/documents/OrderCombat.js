import { hpContext } from "../core/hp-ledger.js";

/* === Совместимость с Foundry VTT v13/v14 (миграция системы с v11) === */
const Dialog = foundry.appv1?.api?.Dialog ?? globalThis.Dialog;

export class OrderCombat extends Combat {
  static FLAG_SCOPE = "Order";
  static FLAG_KEY = "teamInitiative";
  static INITIATIVE_MODES = Object.freeze({
    TEAM: "team",
    ALTERNATING: "alternating"
  });
  static MAX_TURN_HISTORY = 200;
  /** Выбор следующего в ленте хода сорван (бой удалён или закончен, пока ГМ выбирал). */
  static PICK_ABORTED = Symbol("OrderCombat.pickAborted");
  static END_TURN_DAMAGE_BY_DEBUFF = Object.freeze({
    Poisoned: Object.freeze({ 1: 10, 2: 20, 3: 30 }),
    Bleeding: Object.freeze({ 1: 10, 2: 20, 3: 30 }),
    Burning: Object.freeze({ 1: 15, 2: 30, 3: 50 })
  });
  static END_TURN_STRESS_BY_DEBUFF = Object.freeze({
    Fear: Object.freeze({ 1: 5, 2: 10, 3: 15 })
  });
  static DEBUFF_LABELS = Object.freeze({
    Poisoned: "Отравление",
    Bleeding: "Кровотечение",
    Burning: "Горение",
    Fear: "Страх"
  });

  /* -----------------------------
   * Helpers: flags + teams
   * ----------------------------- */

  _getDisposition(combatant) {
    // Prefer token disposition (combatants are token-based in encounters)
    const disp = combatant?.token?.disposition;
    if (disp !== undefined && disp !== null) return disp;
    // Fallback: try token document if available
    const docDisp = combatant?.token?.document?.disposition;
    if (docDisp !== undefined && docDisp !== null) return docDisp;
    return null;
  }

  _getTeamKey(combatant) {
    const disp = this._getDisposition(combatant);
    if (disp === CONST.TOKEN_DISPOSITIONS.HOSTILE) return "enemies";
    if (disp === CONST.TOKEN_DISPOSITIONS.SECRET) return "enemies";
    if (disp === CONST.TOKEN_DISPOSITIONS.FRIENDLY) return "players";
    if (disp === CONST.TOKEN_DISPOSITIONS.NEUTRAL) return "players";

    // Fallback to ownership if disposition not available (safety)
    return combatant?.actor?.hasPlayerOwner ? "players" : "enemies";
  }

  _otherTeam(teamKey) {
    return teamKey === "players" ? "enemies" : "players";
  }

  _normalizeInitiativeMode(mode) {
    return mode === OrderCombat.INITIATIVE_MODES.ALTERNATING
      ? OrderCombat.INITIATIVE_MODES.ALTERNATING
      : OrderCombat.INITIATIVE_MODES.TEAM;
  }

  _isAlternatingMode(st) {
    return this._normalizeInitiativeMode(st?.initiativeMode) === OrderCombat.INITIATIVE_MODES.ALTERNATING;
  }

  _shouldPostHpChatLog(actor) {
    return String(actor?.type ?? "").trim().toLowerCase() !== "npc";
  }

  async _getState() {
    const st = this.getFlag(OrderCombat.FLAG_SCOPE, OrderCombat.FLAG_KEY);
    return st ?? null;
  }

  async _setState(patch) {
    const prev = (await this._getState()) ?? {};
    const next = foundry.utils.mergeObject(prev, patch, { inplace: false });
    // setFlag — штатный метод Document v11
    return this.setFlag(OrderCombat.FLAG_SCOPE, OrderCombat.FLAG_KEY, next);
  }

  _normalizeActed(acted) {
    return {
      players: Array.from(new Set(Array.isArray(acted?.players) ? acted.players : [])),
      enemies: Array.from(new Set(Array.isArray(acted?.enemies) ? acted.enemies : []))
    };
  }

  _normalizeHistory(st) {
    const raw = st?.history ?? {};
    const entries = Array.isArray(raw.entries)
      ? raw.entries.filter((e) => e && typeof e === "object")
      : [];
    const fallbackIndex = entries.length ? entries.length - 1 : -1;
    const indexRaw = Number(raw.index);
    const index = Number.isInteger(indexRaw)
      ? Math.max(-1, Math.min(entries.length - 1, indexRaw))
      : fallbackIndex;
    return { entries, index };
  }

  _getCurrentHistoryEntry(st) {
    return {
      round: Number(this.round ?? 0) || 0,
      turn: Number(this.turn ?? 0) || 0,
      combatantId: this.combatant?.id ?? null,
      activeTeam: st?.activeTeam ?? st?.firstTeam ?? "players",
      acted: this._normalizeActed(st?.acted)
    };
  }

  _isSameHistoryEntry(a, b) {
    if (!a || !b) return false;
    if ((Number(a.round) || 0) !== (Number(b.round) || 0)) return false;
    if ((Number(a.turn) || 0) !== (Number(b.turn) || 0)) return false;
    if (String(a.combatantId ?? "") !== String(b.combatantId ?? "")) return false;
    if (String(a.activeTeam ?? "") !== String(b.activeTeam ?? "")) return false;

    const actedA = this._normalizeActed(a.acted);
    const actedB = this._normalizeActed(b.acted);
    return (actedA.players.join("|") === actedB.players.join("|"))
      && (actedA.enemies.join("|") === actedB.enemies.join("|"));
  }

  /**
   * Чей ход идёт на самом деле. Нужен ленте хода (ui/OrderTurnStrip.js): пока ГМ выбирает
   * следующего, указатель боя ещё стоит на прошлом участнике, а ход уже ничей.
   */
  _osTurnPatch() {
    return { turnOf: this.combatant?.id ?? null, choosing: null };
  }

  async _resetTurnHistory(st) {
    const entry = this._getCurrentHistoryEntry(st);
    await this._setState({
      history: {
        entries: [entry],
        index: 0
      },
      ...this._osTurnPatch()
    });
  }

  async _ensureTurnHistoryInitialized(st) {
    const history = this._normalizeHistory(st);
    if (history.entries.length) return history;
    await this._resetTurnHistory(st);
    return this._normalizeHistory((await this._getState()) ?? {});
  }

  async _pushTurnHistorySnapshot(st) {
    const state = st ?? ((await this._getState()) ?? {});
    const history = this._normalizeHistory(state);
    let entries = history.entries.slice();
    let index = history.index;
    if (index < 0) index = entries.length - 1;

    // After rollback, new move should drop the "future" branch.
    if (index < entries.length - 1) entries = entries.slice(0, index + 1);

    const entry = this._getCurrentHistoryEntry(state);
    const last = entries[entries.length - 1];
    const turnPatch = this._osTurnPatch();
    const turnStale = !("turnOf" in state) || (state.turnOf ?? null) !== turnPatch.turnOf || !!state.choosing;
    if (last && this._isSameHistoryEntry(last, entry)) {
      if (index !== entries.length - 1 || turnStale) {
        await this._setState({ history: { entries, index: entries.length - 1 }, ...turnPatch });
      }
      return;
    }

    entries.push(entry);
    if (entries.length > OrderCombat.MAX_TURN_HISTORY) {
      entries = entries.slice(entries.length - OrderCombat.MAX_TURN_HISTORY);
    }

    await this._setState({
      history: {
        entries,
        index: entries.length - 1
      },
      ...turnPatch
    });
  }

  _resolveHistoryTurnIndex(entry) {
    const turns = this.turns ?? [];
    if (!turns.length) return null;

    const byId = String(entry?.combatantId ?? "").trim();
    if (byId) {
      const idx = turns.findIndex(t => t.id === byId);
      if (idx >= 0) return idx;
    }

    const rawTurn = Number(entry?.turn);
    if (Number.isInteger(rawTurn)) {
      return Math.max(0, Math.min(turns.length - 1, rawTurn));
    }

    return 0;
  }

  _getTeamCombatants(teamKey) {
    return this.combatants.filter(c => this._getTeamKey(c) === teamKey);
  }

  _getUnactedCombatants(teamKey, actedIds) {
    const team = this._getTeamCombatants(teamKey);
    return team.filter(c => !actedIds.includes(c.id));
  }

  /**
   * Кто ходит следующим. Порядок такой:
   *  1. ГМ уже кликнул по портрету в ленте хода (osPassTurnTo) — берём его выбор;
   *  2. кандидат один — выбирать не из кого;
   *  3. лента хода включена — ждём клика ГМа по портрету (ui/OrderTurnStrip.js);
   *  4. иначе прежнее окно со списком.
   * @returns {Promise<string|null|symbol>} id участника; null — «по порядку инициативы»;
   *          OrderCombat.PICK_ABORTED — бой исчез, пока ГМ выбирал: ничего не делать.
   */
  async _promptChooseNextCombatant(teamKey, candidates) {
    if (!candidates.length) return null;

    const pre = this._osPreselect;
    if (pre && candidates.some(c => c.id === pre)) return pre;
    if (candidates.length === 1) return candidates[0].id;

    const strip = game.Order?.turnStrip;
    if (strip?.enabled?.()) {
      this._osChoosing = true;
      try {
        await this._setState({ turnOf: null, choosing: { team: teamKey, ids: candidates.map(c => c.id) } });
        const id = await strip.pick(this, teamKey, candidates);
        return id === false ? OrderCombat.PICK_ABORTED : (id || null);
      } finally {
        this._osChoosing = false;
      }
    }
    return this._promptChooseNextCombatantDialog(teamKey, candidates);
  }

  /** Запасной путь: окно со списком имён (лента хода выключена в настройках клиента). */
  async _promptChooseNextCombatantDialog(teamKey, candidates) {
    if (!candidates.length) return null;

    // удобный список
    const opts = candidates
      .map(c => `<option value="${c.id}">${c.name ?? c.actor?.name ?? c.id}</option>`)
      .join("");

    return new Promise(resolve => {
      new Dialog({
        title: teamKey === "players" ? "Передать инициативу: Игроки" : "Передать инициативу: Враги",
        content: `
          <form>
            <div class="form-group">
              <label>Кто ходит следующим?</label>
              <select name="next" style="width:100%">${opts}</select>
            </div>
          </form>
        `,
        buttons: {
          ok: {
            label: "Передать ход",
            callback: html => {
              const id = html.find('select[name="next"]').val();
              resolve(id || null);
            }
          }
        },
        default: "ok",
        close: () => resolve(null)
      }).render(true);
    });
  }

  /** Пока лента ждёт выбора ГМа, ход нельзя двигать ещё раз: сначала выбор. */
  _osBlockedByChoice() {
    if (!this._osChoosing) return false;
    ui.notifications?.info?.("Сначала передайте ход: кликните по портрету в ленте хода вверху экрана.");
    return true;
  }

  /**
   * Кому сейчас можно передать ход — по тем же правилам, что nextTurn, но без записей.
   * Лента хода подсвечивает этих участников у ГМа.
   * @returns {{team: string|null, ids: string[], newRound?: boolean}} newRound — выбор начнёт следующий раунд
   */
  osPreviewCandidates() {
    const st = this.getFlag(OrderCombat.FLAG_SCOPE, OrderCombat.FLAG_KEY) ?? {};
    if (!this.started) return { team: null, ids: [] };
    if (Array.isArray(st.choosing?.ids) && st.choosing.ids.length) {
      return { team: st.choosing.team ?? null, ids: st.choosing.ids.filter(id => this.combatants.has(id)) };
    }
    const firstTeam = st.firstTeam ?? "players";
    const alternating = this._isAlternatingMode(st);
    const activeTeam = st.activeTeam ?? firstTeam;
    const acted = this._normalizeActed(st.acted);
    const ids = (list) => list.map(c => c.id);

    // раунд сменили руками: nextTurn начнёт его заново с первой команды
    if ((st.round ?? null) !== (this.round ?? 1)) return { team: firstTeam, ids: ids(this._getTeamCombatants(firstTeam)) };

    const current = this.combatant;
    let currentTeam = null;
    if (current) {
      currentTeam = this._getTeamKey(current);
      if ((alternating || currentTeam === activeTeam) && !acted[currentTeam].includes(current.id)) acted[currentTeam].push(current.id);
    }
    const teamToContinue = alternating ? (currentTeam ?? activeTeam) : activeTeam;
    const other = this._otherTeam(teamToContinue);
    const same = this._getUnactedCombatants(teamToContinue, acted[teamToContinue]);
    const rest = this._getUnactedCombatants(other, acted[other]);

    if (alternating) {
      if (rest.length) return { team: other, ids: ids(rest) };
      if (same.length) return { team: teamToContinue, ids: ids(same) };
    } else {
      if (same.length) return { team: teamToContinue, ids: ids(same) };
      if (rest.length) return { team: other, ids: ids(rest) };
    }
    // обе команды сходили: следующий раунд начинает первая команда
    return { team: firstTeam, ids: ids(this._getTeamCombatants(firstTeam)), newRound: true };
  }

  /**
   * ГМ кликнул по портрету в ленте хода: закончить текущий ход и передать его этому участнику.
   * Вся запись идёт через nextTurn, как при кнопке трекера.
   */
  async osPassTurnTo(combatantId) {
    if (!game.user.isGM || !combatantId || this._osChoosing) return this;
    if (!this.osPreviewCandidates().ids.includes(combatantId)) return this;
    this._osPreselect = combatantId;
    try {
      return await this.nextTurn();
    } finally {
      this._osPreselect = null;
    }
  }

  async _jumpToCombatantId(combatantId) {
    const idx = this.turns.findIndex(t => t.id === combatantId);
    if (idx < 0) return;
    // update({turn}) — штатно для Combat/Document
    await this.update({ turn: idx }); // :contentReference[oaicite:1]{index=1}
  }

  _getDebuffStage(actor, debuffKey) {
    if (!actor || !debuffKey) return 0;
    const effect = (actor.effects ?? []).find(e => e?.getFlag?.("Order", "debuffKey") === debuffKey);
    const stage = Number(effect?.getFlag?.("Order", "stateKey") ?? 0) || 0;
    return Math.max(0, Math.min(3, stage));
  }

  _collectEndTurnDebuffPayload(actor) {
    const details = [];
    let totalDamage = 0;
    let totalStress = 0;

    for (const [key, byStage] of Object.entries(OrderCombat.END_TURN_DAMAGE_BY_DEBUFF)) {
      const stage = this._getDebuffStage(actor, key);
      const amount = Number(byStage?.[stage] ?? 0) || 0;
      if (!amount) continue;
      totalDamage += amount;
      details.push(`${OrderCombat.DEBUFF_LABELS[key] || key} ${stage}: -${amount} HP`);
    }

    for (const [key, byStage] of Object.entries(OrderCombat.END_TURN_STRESS_BY_DEBUFF)) {
      const stage = this._getDebuffStage(actor, key);
      const amount = Number(byStage?.[stage] ?? 0) || 0;
      if (!amount) continue;
      totalStress += amount;
      details.push(`${OrderCombat.DEBUFF_LABELS[key] || key} ${stage}: +${amount} Stress`);
    }

    return { totalDamage, totalStress, details };
  }

  async _applyEndTurnDebuffsForCombatant(combatant) {
    const actor = combatant?.actor ?? game.actors?.get(combatant?.actorId ?? null) ?? null;
    if (!actor) return;

    const payload = this._collectEndTurnDebuffPayload(actor);
    if (!payload.totalDamage && !payload.totalStress) return;

    const hpObj = actor.system?.Health ?? null;
    const stressObj = actor.system?.Stress ?? null;
    const hpCur = Number(hpObj?.value ?? 0) || 0;
    const stressCur = Number(stressObj?.value ?? 0) || 0;
    const stressMax = Number(stressObj?.max ?? 0) || 0;

    const updateData = {};
    let hpNext = hpCur;
    let stressNext = stressCur;

    if (hpObj && payload.totalDamage > 0) {
      hpNext = Math.max(0, hpCur - payload.totalDamage);
      updateData["system.Health.value"] = hpNext;
    }

    if (stressObj && payload.totalStress > 0) {
      stressNext = stressMax > 0
        ? Math.min(stressMax, stressCur + payload.totalStress)
        : (stressCur + payload.totalStress);
      updateData["system.Stress.value"] = stressNext;
    }

    if (!Object.keys(updateData).length) return;
    // подпись для журнала ХП: что именно сработало в конце хода (core/hp-ledger.js)
    await actor.update(updateData, hpContext({ label: "Конец хода", note: payload.details.map((d) => String(d).replace(/:.*$/, "")).join(", ") }));

    const token = combatant?.tokenId ? canvas.tokens?.get(combatant.tokenId) : null;
    const name = combatant?.name ?? token?.name ?? actor?.name ?? "Actor";
    const summary = [];
    if (payload.totalDamage > 0) summary.push(`HP ${hpCur} -> ${hpNext}`);
    if (payload.totalStress > 0) summary.push(`Stress ${stressCur} -> ${stressNext}`);

    if (this._shouldPostHpChatLog(actor)) {
      await ChatMessage.create({
        speaker: ChatMessage.getSpeaker({ actor, token }),
        content: `<p><strong>${name}</strong>: эффекты конца хода (${payload.details.join(", ")}). ${summary.join(", ")}.</p>`,
        style: CONST.CHAT_MESSAGE_STYLES.OTHER
      });
    }
  }

  /* -----------------------------
   * Start Combat
   * ----------------------------- */

  async startCombat(ids, { updateTurn = true } = {}) {
    const combatants = this.combatants;
    const playerCombatants = combatants.filter(c => this._getTeamKey(c) === "players");
    const enemyCombatants = combatants.filter(c => this._getTeamKey(c) === "enemies");

    const startConfig = await new Promise((resolve) => {
      new Dialog({
        title: "Выбор инициативы",
        content: `
        <form>
          <p>Режим инициативы:</p>
          <div>
            <label><input type="radio" name="initiativeMode" value="team" checked /> По командам</label><br/>
            <label><input type="radio" name="initiativeMode" value="alternating" /> Чередование команд</label>
          </div>
          <hr/>
          <p>Кто ходит первым:</p>
          <div>
            <label><input type="radio" name="team" value="players" checked /> Игроки</label><br/>
            <label><input type="radio" name="team" value="enemies" /> Враги</label>
          </div>
        </form>
      `,
        buttons: {
          ok: {
            label: "Подтвердить",
            callback: (html) => resolve({
              firstTeam: html.find('input[name="team"]:checked').val() ?? null,
              initiativeMode: html.find('input[name="initiativeMode"]:checked').val() ?? OrderCombat.INITIATIVE_MODES.TEAM
            })
          },
          cancel: { label: "Отмена", callback: () => resolve(null) }
        },
        default: "ok",
        close: () => resolve(null)
      }).render(true);
    });

    const firstTeamRaw = startConfig?.firstTeam;
    if (!firstTeamRaw) return;
    const firstTeam = firstTeamRaw === "enemies" ? "enemies" : "players";

    const initiativeMode = this._normalizeInitiativeMode(startConfig?.initiativeMode);
    if (initiativeMode === OrderCombat.INITIATIVE_MODES.ALTERNATING) {
      await this._setAlternatingInitiativeOrder(firstTeam, playerCombatants, enemyCombatants);
    } else {
      const secondTeam = firstTeam === "players" ? "enemies" : "players";
      const firstInitiative = 10;
      const secondInitiative = 9;

      await this._setInitiativeForTeam(firstTeam === "players" ? playerCombatants : enemyCombatants, firstInitiative);
      await this._setInitiativeForTeam(secondTeam === "players" ? playerCombatants : enemyCombatants, secondInitiative);
    }

    // ВАЖНО: state НЕ ставим здесь (round еще не финальный)

    await super.startCombat(ids, { updateTurn });

    // ВАЖНО: после super.startCombat round уже корректный (обычно 1)
    await this._setState({
      firstTeam,
      initiativeMode,
      activeTeam: firstTeam,
      round: this.round ?? 1,
      acted: { players: [], enemies: [] },
      initialized: true
    });

    // первый выбор в команде — сразу показываем
    if (game.user.isGM) {
      const candidates = this._getUnactedCombatants(firstTeam, []);
      const nextId = await this._promptChooseNextCombatant(firstTeam, candidates);
      if (nextId === OrderCombat.PICK_ABORTED) return;
      if (nextId) await this._jumpToCombatantId(nextId);
    }

    await this._resetTurnHistory((await this._getState()) ?? {});
  }


  async _setInitiativeForTeam(teamCombatants, initiative) {
    for (const combatant of teamCombatants) {
      await combatant.update({ initiative });
    }
  }

  async _setAlternatingInitiativeOrder(firstTeam, players, enemies) {
    const firstQueue = (firstTeam === "players" ? players : enemies).slice();
    const secondQueue = (firstTeam === "players" ? enemies : players).slice();
    const order = [];

    while (firstQueue.length || secondQueue.length) {
      if (firstQueue.length) order.push(firstQueue.shift());
      if (secondQueue.length) order.push(secondQueue.shift());
    }

    let initiative = order.length;
    for (const combatant of order) {
      await combatant.update({ initiative });
      initiative -= 1;
    }
  }

  /* -----------------------------
   * Core: dynamic team passing
   * ----------------------------- */

  async nextTurn(...args) {
    // Обычно Combat двигает turn сам, но мы берём управление на себя
    if (!game.user.isGM) return super.nextTurn(...args); // пусть GM рулит
    if (this._osBlockedByChoice()) return this;

    const st = (await this._getState()) ?? {};
    await this._ensureTurnHistoryInitialized(st);
    const firstTeam = st.firstTeam ?? "players";
    const isAlternatingMode = this._isAlternatingMode(st);
    const activeTeam = st.activeTeam ?? firstTeam;

    // если раунд сменился руками/модулем — синхронизируем
    const currentRound = this.round ?? 1;

    // Если раунд реально поменялся (после nextRound/ручного изменения) — синхронизируем,
    // но НЕ делаем super.nextTurn (иначе снова перескочит по инициативе).
    if (st.round !== currentRound) {
      await this._setState({
        round: currentRound,
        activeTeam: firstTeam,
        acted: { players: [], enemies: [] },
        initialized: true
      });

      // Сразу выбираем первого в firstTeam
      const candidates = this._getUnactedCombatants(firstTeam, []);
      const nextId = await this._promptChooseNextCombatant(firstTeam, candidates);
      if (nextId === OrderCombat.PICK_ABORTED) return this;
      if (nextId) await this._jumpToCombatantId(nextId);
      await this._resetTurnHistory((await this._getState()) ?? {});
      return this;
    }


    // текущий комбатант
    const current = this.combatant;
    let currentTeam = null;
    if (current) {
      const team = this._getTeamKey(current);
      currentTeam = team;
      const acted = st.acted ?? { players: [], enemies: [] };

      if (isAlternatingMode || team === activeTeam) {
        const list = Array.from(acted[team] ?? []);
        // Ход уже записан как сделанный (страницу перезагрузили, пока ГМ выбирал следующего,
        // или указатель вернулся на сходившего) — урон конца хода второй раз не списываем.
        if (!list.includes(current.id)) {
          await this._applyEndTurnDebuffsForCombatant(current);
          // ход бойца закончился: счётчики среды (воздух под водой — mechanics/OrderHazards.js)
          try { Hooks.callAll("orderTurnEnd", this, current); } catch (err) { console.warn("Order | orderTurnEnd hook", err); }
          list.push(current.id);
          acted[team] = list;
          await this._setState({ acted });
        }
      }
    }

    // обновляем state после возможной записи
    const st2 = (await this._getState()) ?? {};
    const acted2 = st2.acted ?? { players: [], enemies: [] };
    const teamToContinue = isAlternatingMode ? (currentTeam ?? activeTeam) : activeTeam;
    const other = this._otherTeam(teamToContinue);
    const remainSameTeam = this._getUnactedCombatants(teamToContinue, acted2[teamToContinue] ?? []);
    const remainOther = this._getUnactedCombatants(other, acted2[other] ?? []);

    if (isAlternatingMode) {
      const nextTeam = remainOther.length
        ? other
        : (remainSameTeam.length ? teamToContinue : null);

      if (nextTeam) {
        const nextCandidates = nextTeam === teamToContinue ? remainSameTeam : remainOther;
        if (nextTeam !== activeTeam) await this._setState({ activeTeam: nextTeam });
        const nextId = await this._promptChooseNextCombatant(nextTeam, nextCandidates);
        if (nextId === OrderCombat.PICK_ABORTED) return this;
        if (nextId) {
          await this._jumpToCombatantId(nextId);
          await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
          return this;
        }
        const out = await super.nextTurn(...args);
        await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
        return out;
      }
    } else {
      // 1) пробуем продолжить ход в той же команде
      if (remainSameTeam.length) {
        const nextId = await this._promptChooseNextCombatant(activeTeam, remainSameTeam);
        if (nextId === OrderCombat.PICK_ABORTED) return this;
        if (nextId) {
          await this._jumpToCombatantId(nextId);
          await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
          return this;
        }
        // если диалог закрыли — fallback на стандартный nextTurn
        const out = await super.nextTurn(...args);
        await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
        return out;
      }

      // 2) команда закончила — переключаемся на другую
      if (remainOther.length) {
        await this._setState({ activeTeam: other });
        const nextId = await this._promptChooseNextCombatant(other, remainOther);
        if (nextId === OrderCombat.PICK_ABORTED) return this;
        if (nextId) {
          await this._jumpToCombatantId(nextId);
          await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
          return this;
        }
        const out = await super.nextTurn(...args);
        await this._pushTurnHistorySnapshot((await this._getState()) ?? {});
        return out;
      }
    }

    // 3) обе команды сходили — следующий раунд
    this._suppressEndTurnInNextRound = true;
    try {
      return await this.nextRound();
    } finally {
      this._suppressEndTurnInNextRound = false;
    }
  }

  async nextRound(...args) {
    if (game.user.isGM && !this._suppressEndTurnInNextRound) {
      if (this._osBlockedByChoice()) return this;
      const current = this.combatant;
      if (current) await this._applyEndTurnDebuffsForCombatant(current);
    }
    // стандартно увеличиваем раунд
    await super.nextRound(...args); // :contentReference[oaicite:3]{index=3}

    // сбрасываем "кто сходил" и начинаем снова с firstTeam
    const st = (await this._getState()) ?? {};
    const firstTeam = st.firstTeam ?? "players";

    await this._setState({
      round: this.round ?? 0,
      activeTeam: firstTeam,
      acted: { players: [], enemies: [] }
    });

    if (game.user.isGM) {
      const candidates = this._getUnactedCombatants(firstTeam, []);
      const nextId = await this._promptChooseNextCombatant(firstTeam, candidates);
      if (nextId === OrderCombat.PICK_ABORTED) return this;
      if (nextId) await this._jumpToCombatantId(nextId);
    }

    await this._pushTurnHistorySnapshot((await this._getState()) ?? {});

    return this;
  }

  async previousTurn(...args) {
    if (!game.user.isGM) return super.previousTurn(...args);
    if (this._osBlockedByChoice()) return this;

    const st = (await this._getState()) ?? {};
    const history = this._normalizeHistory(st);
    if (!history.entries.length || history.index <= 0) {
      return this;
    }

    const targetIndex = history.index - 1;
    const target = history.entries[targetIndex];
    const turn = this._resolveHistoryTurnIndex(target);
    const round = Number(target?.round);

    const updateData = {};
    if (Number.isInteger(round) && round >= 0 && round !== this.round) updateData.round = round;
    if (Number.isInteger(turn) && turn >= 0 && turn !== this.turn) updateData.turn = turn;

    if (Object.keys(updateData).length) {
      await this.update(updateData, { direction: -1 });
    }

    // Rollback should drop all future snapshots and restore team tracking.
    const nextEntries = history.entries.slice(0, targetIndex + 1);
    await this._setState({
      round: Number.isInteger(round) && round >= 0 ? round : (this.round ?? 0),
      activeTeam: target?.activeTeam ?? st.firstTeam ?? "players",
      acted: this._normalizeActed(target?.acted),
      history: {
        entries: nextEntries,
        index: nextEntries.length - 1
      },
      initialized: true,
      ...this._osTurnPatch()
    });

    return this;
  }

  manageTurnEvents() {
    // До старта боя или при пустом энкаунтере
    if (!this.started) return;

    // turns может быть пустым/не готовым сразу после добавления combatant
    const turns = this.turns ?? [];
    if (!turns.length) return;

    // Combat.combatant в v11 может быть null/undefined если turn невалидный
    const current = this.combatant;
    const currentId = current?.id ?? current?._id ?? null;
    if (!currentId) return;

    // дальше твоя логика, где раньше было this.combatant.combatantId / this.combatant.id
    // ...
  }

}
