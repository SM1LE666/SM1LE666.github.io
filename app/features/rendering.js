(function () {
  function formatNumber(value) {
    const formatter = window.FaceitAPI?.formatNumber?.bind(window.FaceitAPI);
    return formatter ? formatter(value) : String(value);
  }

  function formatStatRow(text) {
    const idx = text.indexOf(":");
    if (idx === -1) {
      return `<span class="stat-row-full">${text}</span>`;
    }
    const label = text.slice(0, idx + 1).trim();
    const value = text.slice(idx + 1).trim();
    return `<span class="stat-row-label">${label}</span><span class="stat-row-value">${value}</span>`;
  }

  // Цвет рейтинга винрейта (те же пороги, что на вкладке Maps)
  function winRateClass(winRate) {
    if (winRate < 40) return "wr-poor";
    if (winRate < 55) return "wr-avg";
    return "wr-good";
  }

  // "de_Nuke" / "Dust 2" -> "nuke" / "dust_2": ключ для фона карты
  function normalizeMapKey(name) {
    return String(name || "")
      .trim()
      .toLowerCase()
      .replace(/^de_/, "")
      .replace(/\s+/g, "_")
      .replace(/[^a-z0-9_]/g, "");
  }

  function renderMapBox(map) {
    if (!map) return `<p>Not enough data</p>`;
    const winRate = Number(map.winRate) || 0;

    return `
      <p class="stat-row">${formatStatRow(`Map: ${map.name}`)}</p>
      <p class="stat-row">${formatStatRow(`Matches: ${map.matches}`)}</p>
      <p class="stat-row"><span class="stat-row-label">Win Rate:</span><span class="stat-row-value ${winRateClass(winRate)}">${winRate.toFixed(1)}%</span></p>
      <p class="stat-row">${formatStatRow(`K/D: ${map.kd.toFixed(2)}`)}</p>
      <p class="stat-row">${formatStatRow(`Headshots: ${map.hs.toFixed(1)}%`)}</p>
    `;
  }

  // Оценка HLTV-метрики 0 - 100: четыре уровня
  function getScoreRating(value) {
    if (value < 40) return { text: "Weak", class: "poor" };
    if (value < 60) return { text: "Average", class: "okay" };
    if (value < 80) return { text: "Good", class: "good" };
    return { text: "Elite", class: "elite" };
  }

  // Плавный цвет от красного (0) к зелёному (100)
  function getScoreColor(value) {
    const v = Math.min(Math.max(Number(value) || 0, 0), 100);
    return `hsl(${Math.round(v * 1.25)} 85% 52%)`;
  }

  // Пороги уровней FACEIT CS2 (минимальный ELO каждого уровня)
  const FACEIT_LEVEL_MIN_ELO = [
    100, 501, 751, 901, 1051, 1201, 1351, 1531, 1751, 2001,
  ];

  function getEloProgress(elo) {
    const value = Number(elo) || 0;
    if (value <= 0) return null;

    let idx = 0;
    FACEIT_LEVEL_MIN_ELO.forEach((min, i) => {
      if (value >= min) idx = i;
    });

    if (idx === FACEIT_LEVEL_MIN_ELO.length - 1) {
      return { pct: 100, text: "Max level reached" };
    }

    const from = FACEIT_LEVEL_MIN_ELO[idx];
    const to = FACEIT_LEVEL_MIN_ELO[idx + 1];
    const pct = Math.min(
      Math.max(Math.round(((value - from) / (to - from)) * 100), 0),
      100,
    );
    return { pct, text: `${formatNumber(to - value)} ELO to Level ${idx + 2}` };
  }

  // Нормализатор метрик под шкалу 0-100%
  function normalizeMetric(type, rawValue) {
    const val = parseFloat(rawValue) || 0;

    switch (type) {
      case "winrate":
      case "hs":
        return Math.min(Math.max(Math.round(val), 0), 100);

      case "kd":
        const kdNormalized = ((val - 0.6) / 0.9) * 100;
        return Math.min(Math.max(Math.round(kdNormalized), 0), 100);

      case "avgKills":
        const killsNormalized = ((val - 10) / 12) * 100;
        return Math.min(Math.max(Math.round(killsNormalized), 0), 100);

      default:
        return Math.min(Math.max(Math.round(val), 0), 100);
    }
  }

  // ---- Clutching -------------------------------------------------------
  // Калибровочные константы: уровень «среднего» игрока, которому соответствует 50 баллов.
  // Подбираются по реальным данным (см. комментарий в computeClutchScore).
  const CLUTCH_REF_WEIGHTED = 1.5; // взвешенные клатчи за матч (1v1×1 … 1v5×5)
  const CLUTCH_REF_TOTAL = 0.9; // выигранные клатчи за матч, когда нет разбивки по 1vX
  const CLUTCH_FULL_CONFIDENCE_MATCHES = 30; // при меньшем числе матчей оценка сжимается к 50
  const CLUTCH_KEYS = [
    "Total 1v1 Wins",
    "Total 1v2 Wins",
    "Total 1v3 Wins",
    "Total 1v4 Wins",
    "Total 1v5 Wins",
  ];

  // Оценка клатчей 0 - 100.
  //  - считается на МАТЧ, а не за всю карьеру, поэтому не зависит от числа сыгранных игр;
  //  - 1v2...1v5 весят больше, чем 1v1 (вес = число соперников);
  //  - шкала плавная: 50 баллов = референсный уровень, 75 = вдвое выше, 87.5 = втрое выше,
  //    поэтому 100 практически недостижимо и топ-игроки различимы;
  //  - не зависит от винрейта и K/D (они уже учтены в других метриках);
  //  - при малой выборке оценка стягивается к 50.
  function computeClutchScore({ lifetime, allMaps, matches, rawKd }) {
    // Разбивка по 1vX из lifetime
    let weighted = 0;
    let lifetimeTotal = 0;
    CLUTCH_KEYS.forEach((key, i) => {
      const v = parseInt(lifetime?.[key], 10);
      if (!isNaN(v) && v > 0) {
        weighted += v * (i + 1);
        lifetimeTotal += v;
      }
    });

    // Общее число клатчей по картам (без разбивки)
    const mapsTotal = Array.isArray(allMaps)
      ? allMaps.reduce((sum, m) => sum + (parseInt(m.clutches, 10) || 0), 0)
      : 0;

    let perMatchValue = null;
    let reference = CLUTCH_REF_WEIGHTED;

    if (matches > 0 && weighted > 0) {
      perMatchValue = weighted / matches;
    } else if (matches > 0 && Math.max(mapsTotal, lifetimeTotal) > 0) {
      perMatchValue = Math.max(mapsTotal, lifetimeTotal) / matches;
      reference = CLUTCH_REF_TOTAL;
    }

    // Данных по клатчам нет: нейтральная оценка от K/D (без «пола» в 20 и без потолка в 100)
    if (perMatchValue === null) {
      const kd = isNaN(rawKd) ? 1 : rawKd;
      return Math.min(Math.max(Math.round(50 + (kd - 1) * 40), 15), 85);
    }

    const ratio = perMatchValue / reference;
    const raw = 100 * (1 - Math.pow(2, -ratio));
    const confidence = Math.min(1, matches / CLUTCH_FULL_CONFIDENCE_MATCHES);
    const shrunk = 50 + (raw - 50) * confidence;

    return Math.min(Math.max(Math.round(shrunk), 0), 100);
  }
  // Плавная S-кривая (сигмоида) в диапазон 0–100:
  // При value === mean возвращает ровно 50.
  // На ±1 scale возвращает ~73 / ~27, на ±2 scale возвращает ~88 / ~12 (без жёсткого обрезания).
  function sigmoidTo100(value, mean, scale) {
    if (!Number.isFinite(value) || scale <= 0) return 50;
    const z = (value - mean) / scale;
    const score = 100 / (1 + Math.exp(-z));
    return Math.min(Math.max(score, 0), 100);
  }

  // Сигмоида с «мягким» нижним хвостом. В проверенной на данных зоне (до одного scale
  // ниже среднего) это обычная сигмоида, дальше вниз z растёт в tailSlope раз медленнее,
  // чтобы пассивный игрок с нормальной успешностью не получал 0-1.
  function sigmoidSoftTail(value, mean, scale, tailSlope = 1 / 3) {
    if (!Number.isFinite(value) || scale <= 0) return 50;
    let z = (value - mean) / scale;
    if (z < -1) z = -1 + (z + 1) * tailSlope;
    return Math.min(Math.max(100 / (1 + Math.exp(-z)), 0), 100);
  }

  function normalizeRate(val) {
    const num = parseFloat(val);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return num > 1 ? num / 100 : num;
  }

  // ---- Шкала «vs FACEIT» -------------------------------------------------
  // У каждой метрики есть «композит» (сырое значение из FACEIT-статистики) и две шкалы:
  //  - proScore: логистика, подогнанная под оценки HLTV у профессионалов (s1mple, donk, b1t, r1nkle).
  //    У обычных игроков она почти всегда в самом низу, различить их нельзя;
  //  - score: положение среди обычных игроков FACEIT. Логистика с центром в медиане и масштабом
  //    IQR / (2 ln 3), посчитанными по 13 игрокам 2-10 уровней без про (пересчёт: запустить computeHltvMetrics на этих игроках и взять медиану и IQR поля raw).
  // Основной показатель на экране это score. proScore в интерфейсе не выводится, он остаётся в данных.
  // Опорные значения получены по очень маленькой выборке: ожидайте ±5-10 баллов.
  const FACEIT_REF = {
    Firepower: { mean: -1.2446, scale: 0.5232 },
    Entrying: { mean: -0.2255, scale: 0.1619 },
    Trading: { mean: 0.1234, scale: 0.2011 },
    Opening: { mean: 0.0885, scale: 0.0181 },
    Sniping: { mean: 0.1019, scale: 0.0366 },
    Utility: { mean: -0.365, scale: 0.7669 },
  };
  // Опорные значения посчитаны по 13 игрокам, поэтому реальный разброс среди всех игроков FACEIT
  // известен плохо. Шкала растянута в 1.5 раза: порядок игроков не меняется, но две почти
  // одинаковые по статистике игры не получают оценки, отличающиеся на 40 баллов.
  const FACEIT_SCALE_SOFTEN = 1.5;
  const relScore = (label, raw) =>
    Math.round(
      sigmoidTo100(
        raw,
        FACEIT_REF[label].mean,
        FACEIT_REF[label].scale * FACEIT_SCALE_SOFTEN,
      ),
    );

  function computeHltvMetrics(profile) {
    const avgStats = profile?.avgStats || {};
    const lifetime = profile?.lifetime || profile?.statsData?.lifetime || {};
    const rawSegments = profile?.statsData?.segments || [];

    // Берем только 5v5 карты, чтобы Wingman не ломал средние ассисты и ADR
    const allMaps = (
      Array.isArray(profile?.allMaps) && profile.allMaps.length
        ? profile.allMaps
        : window.FaceitAPI?.getAllMapsStats?.(rawSegments) || []
    ).filter((m) => !m.mode || m.mode === "5v5");

    // 1. Базовые метрики (используем Total Matches для CS2-статистики)
    const cs2Matches =
      parseInt(lifetime["Total Matches"], 10) ||
      parseInt(avgStats.totalMatches, 10) ||
      parseInt(lifetime["Matches"], 10) ||
      0;

    let rawWinRate = parseFloat(lifetime["Win Rate %"]);
    if (isNaN(rawWinRate) || rawWinRate === 0) {
      const wins = parseInt(lifetime["Wins"] || "0", 10);
      const allMatches = parseInt(lifetime["Matches"] || cs2Matches, 10);
      rawWinRate = allMatches > 0 ? (wins / allMatches) * 100 : 50;
    }

    const rawKd = parseFloat(
      lifetime["Average K/D Ratio"] || avgStats.kd || 1.0,
    );
    const rawAvgKills = parseFloat(avgStats.avgKills || 15);

    const extRounds = parseInt(
      lifetime["Total Rounds with extended stats"] || "0",
      10,
    );
    const extKills = parseInt(
      lifetime["Total Kills with extended stats"] || "0",
      10,
    );

    // 2. Агрегация по 5v5 картам
    let totalAssists = 0;
    let assistRoundsSum = 0;
    let weightedAdrSum = 0;
    let adrRoundsSum = 0;
    let totalMultiKills = 0;
    let mkRoundsSum = 0;

    allMaps.forEach((m) => {
      const s = m.stats || m;
      const r = parseInt(s.rounds ?? s.Rounds ?? 0, 10) || 0;
      const adr = parseFloat(s.adr ?? s.ADR ?? 0) || 0;
      const assists = parseInt(s.assists ?? s.Assists ?? 0, 10) || 0;
      const triples =
        parseInt(s.tripleKills ?? s["Triple Kills"] ?? 0, 10) || 0;
      const quadros =
        parseInt(s.quadroKills ?? s["Quadro Kills"] ?? 0, 10) || 0;
      const pentas = parseInt(s.pentaKills ?? s["Penta Kills"] ?? 0, 10) || 0;

      if (r > 0) {
        if (adr > 0) {
          weightedAdrSum += adr * r;
          adrRoundsSum += r;
        }
        totalAssists += assists;
        assistRoundsSum += r;
        totalMultiKills += triples + quadros + pentas;
        mkRoundsSum += r;
      }
    });

    if (totalMultiKills === 0) {
      totalMultiKills =
        (parseInt(lifetime["Total Triple Kills"], 10) || 0) +
        (parseInt(lifetime["Total Quadro Kills"], 10) || 0) +
        (parseInt(lifetime["Total Penta Kills"], 10) || 0);
      mkRoundsSum = extRounds;
    }

    const adrVal =
      parseFloat(lifetime["ADR"]) ||
      (adrRoundsSum > 0 ? weightedAdrSum / adrRoundsSum : 75);

    const kpr =
      extRounds > 0 && extKills > 0 ? extKills / extRounds : rawAvgKills / 22;

    const apr =
      assistRoundsSum > 0 && totalAssists > 0
        ? totalAssists / assistRoundsSum
        : 0.22;

    // 3. Firepower (Огневая мощь): композит ADR и KPR в одной шкале.
    // Параметры подогнаны под FACEIT-данные (ADR/KPR на FACEIT заметно выше, чем на HLTV)
    // по трём игрокам (s1mple 70, donk 98, b1t 71): ошибка не больше 3 баллов.
    // Мультикиллы не используются: сегменты карт на FACEIT смешивают CS:GO и CS2.
    const fpZ = ((adrVal - 85) / 7.5 + (kpr - 0.83) / 0.075) / 2;
    const firepower = Math.round(sigmoidTo100(fpZ, -0.04, 1.21));

    // 4. Entrying (Энтри): НИЗКАЯ УВЕРЕННОСТЬ. В FACEIT API нет данных об опенинг-смертях,
    // трейдах и «bait»-ассистах, из которых HLTV считает Entrying. По четырём про лучше всего
    // совпало сочетание «высокий KPR, но невысокая успешность первых дуэлей» (HLTV Entrying
    // растёт у тех, кто чаще и охотнее открывает раунд и погибает на этом). Совпадение выше
    // случайного по проверке перемешанными метками, но выборка из 4 игроков очень мала.
    // Вес успешности дуэлей 0.5 (а не 1) нарочно: при полном весе коэффициент, подобранный по
    // про с почти одинаковой успешностью, раздувается на обычных игроках (оценки 2-95).
    const entryRate = normalizeRate(lifetime["Entry Rate"]);
    const entrySuccess = normalizeRate(lifetime["Entry Success Rate"]);
    const entryCount = parseInt(lifetime["Total Entry Count"], 10) || 0;
    const entryWins = parseInt(lifetime["Total Entry Wins"], 10) || 0;
    const entrySuccessExact =
      entryCount > 0 ? entryWins / entryCount : entrySuccess || 0.5205;
    const entZ =
      ((kpr - 0.7646) / 0.1281 -
        (0.5 * (entrySuccessExact - 0.5205)) / 0.0724) /
      1.5;
    const entrying = Math.round(sigmoidTo100(entZ, 0.8466, 1.0388));

    // 5. Trading (Командная игра и размены): ассисты за раунд + флеш-ассисты + выживаемость/винрейт
    const enemiesFlashedPerRound =
      parseFloat(lifetime["Enemies Flashed per Round"]) || 0;
    const trApr = sigmoidTo100(apr, 0.22, 0.05);
    const trFlashAst = sigmoidTo100(enemiesFlashedPerRound, 0.24, 0.12);
    const trKd = sigmoidTo100(rawKd, 1.05, 0.22);
    const trading = Math.round(trApr * 0.5 + trFlashAst * 0.25 + trKd * 0.25);
    const trZ =
      (0.5 * (apr - 0.22)) / 0.05 +
      (0.25 * (enemiesFlashedPerRound - 0.24)) / 0.12 +
      (0.25 * (rawKd - 1.05)) / 0.22;

    // 6. Opening (Опенинг-дуэли): выигранные первые дуэли на раунд (Total Entry Wins / раунды).
    // Это и частота дуэлей, и успешность в одном числе. Лучший признак по проверке
    // leave-one-out на трёх игроках (ошибка ~4 балла на «невиданном» игроке).
    // Параметры подогнаны под s1mple 56, donk 92, b1t 43, r1nkle 62 (коридор 0.155-0.185).
    // Ниже этого коридора калибровки нет: хвост сглажен (sigmoidSoftTail), значения там ориентировочные.
    const entryWinsPerRound =
      extRounds > 0 && entryCount > 0
        ? entryWins / extRounds
        : entryRate * entrySuccess;
    let opening;
    if (entryWinsPerRound > 0) {
      opening = Math.round(sigmoidSoftTail(entryWinsPerRound, 0.1584, 0.0115));
    } else {
      opening = Math.round(sigmoidTo100(rawWinRate, 50, 9));
    }

    // 7. Clutching (Клатчи): ПРИБЛИЖЕНИЕ. HLTV-метрика Closing опирается на время жизни,
    // выживание после установки бомбы и «last alive», этих данных в FACEIT API нет.
    // Используем cs2Matches (194 вместо 276)
    const clutchingScore = computeClutchScore({
      lifetime,
      allMaps,
      matches: cs2Matches,
      rawKd,
    });

    // 8. Sniping (Снайпинг): доля килов со снайперки от всех килов.
    // Важно: поле FACEIT «Sniper Kill Rate per Round» на деле тоже доля килов, а не киллы за раунд,
    // поэтому считаем долю напрямую. Параметры подогнаны под s1mple (87) и donk (5).
    const sniperKillShare =
      extKills > 0 && lifetime["Total Sniper Kills"]
        ? parseInt(lifetime["Total Sniper Kills"], 10) / extKills
        : normalizeRate(lifetime["Sniper Kill Rate"]);

    let sniping;
    if (sniperKillShare > 0) {
      sniping = Math.round(sigmoidTo100(sniperKillShare, 0.25, 0.053));
    } else {
      sniping = 5;
    }

    // 9. Utility (Гранаты): HLTV считает количество брошенных гранат, а не урон.
    // На FACEIT лучше всего различает игроков частота флешек. Подогнано под s1mple (52) и donk (34).
    const flashesPerRound = parseFloat(lifetime["Flashes per Round"]) || 0;
    const utilUsagePerRound =
      parseFloat(lifetime["Utility Usage per Round"]) || 0;

    const utZ =
      (0.7 * (flashesPerRound - 0.47)) / 0.1 +
      (0.3 * (utilUsagePerRound - 0.26)) / 0.08;

    let utility;
    if (flashesPerRound > 0 || utilUsagePerRound > 0) {
      utility = Math.round(
        sigmoidTo100(flashesPerRound, 0.47, 0.1) * 0.7 +
          sigmoidTo100(utilUsagePerRound, 0.26, 0.08) * 0.3,
      );
    } else {
      utility = Math.round(
        sigmoidTo100(adrVal, 75, 14) * 0.7 +
          sigmoidTo100(rawWinRate, 50, 10) * 0.3,
      );
    }

    const hasUtility = flashesPerRound > 0 || utilUsagePerRound > 0;
    const entries = [
      { label: "Firepower", pro: firepower, raw: fpZ },
      { label: "Entrying", pro: entrying, raw: entZ },
      { label: "Trading", pro: trading, raw: trZ },
      {
        label: "Opening",
        pro: opening,
        raw: entryWinsPerRound > 0 ? entryWinsPerRound : null,
      },
      { label: "Sniping", pro: sniping, raw: sniperKillShare },
      { label: "Utility", pro: utility, raw: hasUtility ? utZ : null },
    ];
    const byLabel = {};
    entries.forEach((e) => {
      // Если для метрики нет сырых данных, шкалы совпадают (запасная формула)
      const score = e.raw === null ? e.pro : relScore(e.label, e.raw);
      byLabel[e.label] = {
        label: e.label,
        displayValue: `${score}`,
        score,
        proScore: e.pro,
        raw: e.raw,
      };
    });
    // Clutching почти не связан ни с ELO, ни с оценками HLTV: одна шкала для обоих значений
    byLabel.Clutching = {
      label: "Clutching",
      displayValue: `${clutchingScore}`,
      score: clutchingScore,
      proScore: clutchingScore,
      raw: null,
    };
    return [
      "Firepower",
      "Entrying",
      "Trading",
      "Opening",
      "Clutching",
      "Sniping",
      "Utility",
    ].map((label) => byLabel[label]);
  }

  function renderOverviewStats(container) {
    if (!container || !window.currentPlayerProfile) return;

    const { avgStats, mapAnalysis } = window.currentPlayerProfile;

    const metrics = computeHltvMetrics(window.currentPlayerProfile);

    const metricsCardHtml = `
      <div class="metrics-card slide-in-animation">
        <div class="metrics-card-header">
          <i class="fas fa-chart-bar"></i>
          <span>HLTV Performance Profile</span>
          <p class="how-to-improve"><i class="fas fa-lightbulb"></i> How to improve?</p>
        </div>
        <div class="metrics-grid">
          ${metrics
            .map((m) => {
              const rating = getScoreRating(m.score);
              return `
              <div class="metric-item metric-item-${rating.class}" style="--m-color: ${getScoreColor(m.score)};">
                <div class="metric-item-top">
                  <span class="metric-label">${m.label}</span>
                  <span class="metric-badge badge-${rating.class}">${rating.text}</span>
                </div>
                <div class="metric-item-bottom">
                  <span class="metric-value">${m.displayValue}</span>
                </div>
                <div class="metric-progress-track">
                  <div class="metric-progress-fill" style="width: ${m.score}%;"></div>
                </div>
              </div>
            `;
            })
            .join("")}
        </div>
      </div>
    `;

    // Средняя разница убийств и смертей за матч
    const diffValue =
      parseFloat(avgStats.avgKills) - parseFloat(avgStats.avgDeaths);
    const killDeathDiff = Number.isNaN(diffValue)
      ? "-"
      : `${diffValue > 0 ? "+" : ""}${diffValue.toFixed(1)}`;

    const mapAttr = (map) =>
      map ? ` data-map="${normalizeMapKey(map.name)}"` : "";

    container.innerHTML = `
    ${metricsCardHtml}
    <div class="stats-grid">
      <div class="stats-box slide-in-animation">
        <h3><i class="fas fa-chart-line"></i> Average Statistics</h3>
        <p class="stat-row">${formatStatRow(`Avg. Kills: ${avgStats.avgKills}`)}</p>
        <p class="stat-row">${formatStatRow(`Avg. Deaths: ${avgStats.avgDeaths}`)}</p>
        <p class="stat-row">${formatStatRow(`Avg. Diff: ${killDeathDiff}`)}</p>
        <p class="stat-row">${formatStatRow(`K/D: ${avgStats.kd}`)}</p>
        <p class="stat-row">${formatStatRow(`Headshots: ${avgStats.avgHs}%`)}</p>
      </div>

      <div class="stats-box slide-in-animation"${mapAttr(mapAnalysis.bestMap)}>
        <h3><i class="fas fa-map"></i> Best Map</h3>
        ${renderMapBox(mapAnalysis.bestMap)}
      </div>

      <div class="stats-box slide-in-animation"${mapAttr(mapAnalysis.worstMap)}>
        <h3><i class="fas fa-map-marked-alt"></i> Worst Map</h3>
        ${renderMapBox(mapAnalysis.worstMap)}
      </div>
    </div>
    `;

    applyMapCardBackgrounds(container);
  }

  function renderPlayerCard(
    playerData,
    countryName,
    currentElo,
    avgStats,
    lifetime,
  ) {
    const faceitLevel = playerData.games?.cs2?.skill_level;

    const levelImg = faceitLevel
      ? `<img class="player-level" src="/images/levels/lvl${faceitLevel}.svg" alt="Level ${faceitLevel}" />`
      : "";

    const countryCode = playerData.country
      ? playerData.country.toLowerCase()
      : "";
    const flagImg = countryCode
      ? `<img src="https://flagcdn.com/24x18/${countryCode}.png" alt="${countryName}" style="vertical-align: middle; margin-left: 6px; border-radius: 2px; box-shadow: 0 0 4px rgba(0,0,0,0.4); width: 25px; margin-bottom: 3px;" />`
      : "";

    const eloProgress = getEloProgress(currentElo);
    const eloProgressHtml = eloProgress
      ? `<div class="elo-progress">
            <div class="elo-progress-bar"><div class="elo-progress-fill" style="width: ${eloProgress.pct}%;"></div></div>
            <span class="elo-progress-text">${eloProgress.text}</span>
          </div>`
      : "";

    // Золотая галочка: FACEIT отдаёт флаг `verified` в данных профиля игрока.
    // Оформление (размер, свечение, подсказка) лежит в styles.profile.css (.verified-badge).
    // Подсказка берётся из data-tip, tabindex нужен, чтобы она открывалась тапом на телефоне.
    const VERIFIED_SEAL_PATH =
      "M12.00 0.75 L12.58 0.89 L13.13 1.28 L13.61 1.83 L14.04 2.39 L14.45 2.85 L14.89 3.11 L15.40 3.15 L16.00 3.02 L16.68 2.82 L17.39 2.67 L18.06 2.67 L18.61 2.90 L19.00 3.36 L19.21 3.99 L19.28 4.72 L19.30 5.43 L19.37 6.04 L19.56 6.50 L19.95 6.84 L20.51 7.09 L21.18 7.32 L21.84 7.62 L22.38 8.01 L22.70 8.52 L22.74 9.12 L22.54 9.76 L22.17 10.39 L21.77 10.97 L21.46 11.50 L21.35 12.00 L21.46 12.50 L21.77 13.03 L22.17 13.61 L22.54 14.24 L22.74 14.88 L22.70 15.48 L22.38 15.99 L21.84 16.38 L21.18 16.68 L20.51 16.91 L19.95 17.16 L19.56 17.50 L19.37 17.96 L19.30 18.57 L19.28 19.28 L19.21 20.01 L19.00 20.64 L18.61 21.10 L18.06 21.33 L17.39 21.33 L16.68 21.18 L16.00 20.98 L15.40 20.85 L14.89 20.89 L14.45 21.15 L14.04 21.61 L13.61 22.17 L13.13 22.72 L12.58 23.11 L12.00 23.25 L11.42 23.11 L10.87 22.72 L10.39 22.17 L9.96 21.61 L9.55 21.15 L9.11 20.89 L8.60 20.85 L8.00 20.98 L7.32 21.18 L6.61 21.33 L5.94 21.33 L5.39 21.10 L5.00 20.64 L4.79 20.01 L4.72 19.28 L4.70 18.57 L4.63 17.96 L4.44 17.50 L4.05 17.16 L3.49 16.91 L2.82 16.68 L2.16 16.38 L1.62 15.99 L1.30 15.48 L1.26 14.88 L1.46 14.24 L1.83 13.61 L2.23 13.03 L2.54 12.50 L2.65 12.00 L2.54 11.50 L2.23 10.97 L1.83 10.39 L1.46 9.76 L1.26 9.12 L1.30 8.52 L1.62 8.01 L2.16 7.62 L2.82 7.32 L3.49 7.09 L4.05 6.84 L4.44 6.50 L4.63 6.04 L4.70 5.43 L4.72 4.72 L4.79 3.99 L5.00 3.36 L5.39 2.90 L5.94 2.67 L6.61 2.67 L7.32 2.82 L8.00 3.02 L8.60 3.15 L9.11 3.11 L9.55 2.85 L9.96 2.39 L10.39 1.83 L10.87 1.28 L11.42 0.89Z";
    const verifiedBadge =
      playerData.verified === true
        ? `<span class="verified-badge" role="img" tabindex="0" data-tip="Verified by FACEIT" aria-label="Verified by FACEIT"><svg class="verified-badge-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${VERIFIED_SEAL_PATH}" fill="#f2a900" stroke="#b97a00" stroke-width=".7" stroke-linejoin="round"/><path d="${VERIFIED_SEAL_PATH}" fill="#ffd54a" transform="translate(12 12) scale(.86) translate(-12 -12)"/><ellipse cx="9.3" cy="7.4" rx="4.4" ry="2.1" transform="rotate(-32 9.3 7.4)" fill="#fff" opacity=".35"/><path d="M7.6 12.4l3 3 5.9-6.1" fill="none" stroke="#2a1b00" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`
        : "";

    const winRateText = lifetime["Win Rate %"] || "0";
    const highlights = [
      {
        icon: "fa-gamepad",
        label: "Matches",
        value: formatNumber(avgStats.totalMatches),
      },
      {
        icon: "fa-trophy",
        label: "Win Rate",
        value: `${winRateText}%`,
        cls: winRateClass(parseFloat(winRateText) || 0),
      },
      { icon: "fa-crosshairs", label: "K/D", value: avgStats.kd },
      { icon: "fa-bullseye", label: "Headshots", value: `${avgStats.avgHs}%` },
    ];
    const highlightsHtml = highlights
      .map(
        (h) => `
          <div class="highlight-tile">
            <i class="fas ${h.icon}"></i>
            <span class="highlight-value ${h.cls || ""}">${h.value}</span>
            <span class="highlight-label">${h.label}</span>
          </div>`,
      )
      .join("");

    return `
    <div class="player-card fade-in-animation">
      <div class="player-header">
        <div class="player-avatar">
          <img src="${playerData.avatar || ".png"}" alt="${
            playerData.nickname
          }" onerror="this.src='/assets/favicon.svg';" />
        </div>
        <div class="player-info">
          <h2>${playerData.nickname}${verifiedBadge}</h2>
          <p>Country: ${countryName}${flagImg}</p>
          <a class="faceit-link" href="https://www.faceit.com/en/players/${encodeURIComponent(playerData.nickname)}" target="_blank" rel="noopener noreferrer" title="Open FACEIT profile">
            <img src="/assets/faceit.svg" alt="" />
            <span>FACEIT Profile</span>
            <i class="fas fa-external-link-alt"></i>
          </a>
        </div>
        <div class="player-rating">
          <div class="player-rating-main">
            ${levelImg}
            <span class="player-rating-value">${formatNumber(currentElo)}</span>
            <span class="player-rating-unit">ELO</span>
          </div>
          ${eloProgressHtml}
        </div>
        <div class="player-highlights">${highlightsHtml}
        </div>
      </div>
      <div class="stats-container"></div>
    </div>
  `;
  }

  function applyMapCardBackgrounds(container) {
    if (!container) return;

    const mapCards = container.querySelectorAll(
      ".map-card, .mc-card, .mc-chip[data-map], .stats-box[data-map]",
    );
    const assetBaseUrl = (() => {
      const basePath = window.location.pathname.replace(/\/player\/.*$/, "/");
      const normalizedBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
      return new URL(normalizedBase, window.location.origin).toString();
    })();

    const mapBackgrounds = {
      ancient: new URL("images/maps/ancient.webp", assetBaseUrl).toString(),
      anubis: new URL("images/maps/anubis.webp", assetBaseUrl).toString(),
      dust2: new URL("images/maps/dust2.webp", assetBaseUrl).toString(),
      inferno: new URL("images/maps/inferno.webp", assetBaseUrl).toString(),
      mirage: new URL("images/maps/mirage.webp", assetBaseUrl).toString(),
      nuke: new URL("images/maps/nuke.webp", assetBaseUrl).toString(),
      overpass: new URL("images/maps/overpass.webp", assetBaseUrl).toString(),
      train: new URL("images/maps/train.webp", assetBaseUrl).toString(),
      vertigo: new URL("images/maps/vertigo.webp", assetBaseUrl).toString(),
      cache: new URL("images/maps/cache.webp", assetBaseUrl).toString(),
    };

    mapCards.forEach((card) => {
      const mapKey = card.getAttribute("data-map");
      if (mapKey && mapBackgrounds[mapKey]) {
        const imagePath = mapBackgrounds[mapKey];
        card.style.setProperty("--map-bg-url", `url('${imagePath}')`);
        card.classList.add("has-map-bg");
      }
    });
  }

  document.getElementById("aimTrainerBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (!window.minigameLoaded) {
      const script = document.createElement("script");
      script.src = "/app/features/minigame.js?v=1.4";
      script.onload = () => {
        window.minigameLoaded = true;
        if (typeof window.openModalByRoute === "function") {
          window.openModalByRoute("aim-trainer", true);
        }
      };
      document.body.appendChild(script);
    } else {
      if (typeof window.openModalByRoute === "function") {
        window.openModalByRoute("aim-trainer", true);
      }
    }
  });

  const AppRendering = {
    formatStatRow,
    renderOverviewStats,
    computeHltvMetrics,
    renderPlayerCard,
    applyMapCardBackgrounds,
  };

  if (typeof window !== "undefined") {
    window.AppRendering = AppRendering;
    window.formatStatRow = formatStatRow;
    window.renderOverviewStats = renderOverviewStats;
    window.computeHltvMetrics = computeHltvMetrics;
    window.renderPlayerCard = renderPlayerCard;
    window.applyMapCardBackgrounds = applyMapCardBackgrounds;
  }
})();
