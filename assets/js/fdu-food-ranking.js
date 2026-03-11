(function () {
  const seedEl =
    document.getElementById("ranking-seed") ||
    document.getElementById("food-ranking-seed");
  if (!seedEl) return;

  const DEFAULT_SYNC_INTERVAL_MS = 15000;
  const MIN_SYNC_INTERVAL_MS = 5000;
  const MAX_SYNC_INTERVAL_MS = 60000;
  const REVIEW_FILTER_ALL = "__all__";

  const REQUIRED_AREAS = [
    { id: "guoquan-road", name: "Guoquan Road" },
    { id: "sanhao-bay", name: "Sanhao Bay" },
    { id: "wujiaochang", name: "Wujiaochang" },
  ];

  const ui = {
    mode: document.getElementById("food-board-store-mode"),
    rankingBody: document.getElementById("food-ranking-table-body"),
    areaGrid: document.getElementById("food-area-grid"),
    ratingForm: document.getElementById("food-rating-form"),
    ratingShop: document.getElementById("food-rating-shop"),
    ratingScore: document.getElementById("food-rating-score"),
    ratingUser: document.getElementById("food-rating-user"),
    ratingSubmit: document.getElementById("food-rating-submit"),
    ratingMessage: document.getElementById("food-rating-message"),
    addShopForm: document.getElementById("food-add-shop-form"),
    addShopArea: document.getElementById("food-add-shop-area"),
    addShopName: document.getElementById("food-add-shop-name"),
    addShopOwner: document.getElementById("food-add-shop-owner"),
    addShopSubmit: document.getElementById("food-add-shop-submit"),
    addShopMessage: document.getElementById("food-add-shop-message"),
    reviewForm: document.getElementById("food-review-form"),
    reviewShop: document.getElementById("food-review-shop"),
    reviewDish: document.getElementById("food-review-dish"),
    reviewText: document.getElementById("food-review-text"),
    reviewUser: document.getElementById("food-review-user"),
    reviewSubmit: document.getElementById("food-review-submit"),
    reviewMessage: document.getElementById("food-review-message"),
    reviewFilter: document.getElementById("food-review-filter"),
    reviewList: document.getElementById("food-review-list"),
  };

  let seed = {};
  try {
    seed = JSON.parse(seedEl.textContent || "{}");
  } catch (_) {
    seed = {};
  }

  const storageRoot = resolveStorageRoot(seed);
  const boardLocalStorageKey = storageRoot + "_state_v1";
  const boardRefreshTokenKey = storageRoot + "_refresh_token_v1";

  const areas = normalizeAreas(seed.areas);
  const areaMap = {};
  areas.forEach(function (area) {
    areaMap[area.id] = area;
  });

  const seedShops = buildSeedShops(areas);
  let storeMode = "local";
  let storeModeMessage = "Local mode: data is only stored in this browser.";
  let remoteConfig = null;
  let remoteSyncTimer = null;
  let authClient = null;

  const state = {
    shops: seedShops.slice(),
    ratings: [],
    reviews: [],
  };

  init();

  function init() {
    bindEvents();
    initSmoothAnchor();
    hydrateAreaSelect();
    loadState()
      .then(function () {
        renderAll();
      })
      .catch(function () {
        renderAll();
      });
    window.addEventListener("beforeunload", stopRemoteSync);
  }

  async function loadState() {
    const firebase = normalizeFirebaseConfig(seed.firebase);
    let persisted = { shops: [], ratings: [], reviews: [] };

    if (firebase.enabled) {
      remoteConfig = firebase;
      authClient = createFirebaseAuthClient(
        firebase.apiKey,
        boardRefreshTokenKey
      );
      storeMode = "remote";
      storeModeMessage = "Shared mode (Firebase): connecting...";

      try {
        await authClient.getIdToken();
        persisted = await readRemoteState();
        persisted = await ensureRemoteSeedShops(persisted);
        storeModeMessage =
          "Shared mode (Firebase): ratings and reviews are live for everyone.";
        startRemoteSync(firebase.syncIntervalMs);
      } catch (error) {
        storeMode = "local";
        remoteConfig = null;
        authClient = null;
        persisted = readLocalState();
        storeModeMessage =
          "Firebase connection failed (" +
          explainFirebaseError(error) +
          "), switched back to local mode.";
        // eslint-disable-next-line no-console
        console.error("[FDU Ranking] Firebase init failed:", error);
      }
    } else {
      persisted = readLocalState();
      storeModeMessage = "Local mode: Firebase is not fully configured.";
    }

    applyPersistedState(persisted);
  }

  async function ensureRemoteSeedShops(persisted) {
    const remoteShops = normalizeRemoteCollection(persisted.shops, true)
      .map(function (shop) {
        return normalizeShop(shop, shop && shop.area_id);
      })
      .filter(Boolean);

    const remoteShopIds = new Set(
      remoteShops.map(function (shop) {
        return shop.id;
      })
    );

    const missingSeedShops = seedShops.filter(function (shop) {
      return !remoteShopIds.has(shop.id);
    });

    if (!missingSeedShops.length) {
      return persisted;
    }

    for (let i = 0; i < missingSeedShops.length; i += 1) {
      const shop = Object.assign({}, missingSeedShops[i], {
        created_by: missingSeedShops[i].created_by || "system-seed",
        created_by_uid: missingSeedShops[i].created_by_uid || "system-seed",
      });
      try {
        await writeRemoteItem("shops", shop);
      } catch (_) {
        // Ignore per-item conflicts and continue.
      }
    }

    try {
      return await readRemoteState();
    } catch (_) {
      return persisted;
    }
  }

  function normalizeFirebaseConfig(raw) {
    const fallback = {
      enabled: false,
      databaseUrl: "",
      apiKey: "",
      dataRoot: storageRoot || "fdu_food_ranking",
      syncIntervalMs: DEFAULT_SYNC_INTERVAL_MS,
    };

    if (!raw || typeof raw !== "object") return fallback;

    const databaseUrl =
      typeof raw.database_url === "string" ? raw.database_url.trim() : "";
    const apiKey = typeof raw.api_key === "string" ? raw.api_key.trim() : "";
    const dataRoot =
      typeof raw.data_root === "string" && raw.data_root.trim()
        ? raw.data_root.trim().replace(/^\/+|\/+$/g, "")
        : fallback.dataRoot;
    const syncIntervalMs = clampNumber(
      Number(raw.sync_interval_ms),
      MIN_SYNC_INTERVAL_MS,
      MAX_SYNC_INTERVAL_MS,
      DEFAULT_SYNC_INTERVAL_MS
    );

    const enabled =
      raw.enabled === true &&
      databaseUrl &&
      apiKey &&
      !looksLikePlaceholder(databaseUrl) &&
      !looksLikePlaceholder(apiKey);

    return {
      enabled: enabled,
      databaseUrl: databaseUrl.replace(/\/+$/, ""),
      apiKey: apiKey,
      dataRoot: dataRoot,
      syncIntervalMs: syncIntervalMs,
    };
  }

  function looksLikePlaceholder(value) {
    if (typeof value !== "string") return false;
    return (
      /^replace_with_/i.test(value) ||
      /your_project_id/i.test(value) ||
      /your_firebase_web_api_key/i.test(value)
    );
  }

  async function readRemoteState() {
    const response = await remoteRequest("", {
      method: "GET",
      cache: "no-store",
    });

    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      return { shops: [], ratings: [], reviews: [] };
    }

    return {
      shops: normalizeRemoteCollection(payload.shops, true),
      ratings: normalizeRemoteCollection(payload.ratings, true),
      reviews: normalizeRemoteCollection(payload.reviews, true),
    };
  }

  async function writeRemoteItem(collection, item) {
    await remoteRequest(collection + "/" + encodeURIComponent(item.id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(item),
    });
  }

  async function remoteRequest(path, options, retryOnce) {
    if (!remoteConfig || !authClient) {
      throw new Error("Remote mode is not active.");
    }

    const retry = retryOnce !== false;
    const token = await authClient.getIdToken();
    const url = remoteUrl(path, token);
    const response = await fetch(url, options);

    if ((response.status === 401 || response.status === 403) && retry) {
      await authClient.getIdToken(true);
      return remoteRequest(path, options, false);
    }

    if (!response.ok) {
      let detail = "";
      try {
        detail = await response.text();
      } catch (_) {
        detail = "";
      }
      const compactDetail = sanitizeFirebaseErrorDetail(detail);
      throw new Error(
        "Firebase request failed with status " +
          response.status +
          (compactDetail ? " (" + compactDetail + ")" : "")
      );
    }

    return response;
  }

  function remoteUrl(path, token) {
    const base = remoteConfig.databaseUrl;
    const root = remoteConfig.dataRoot;
    const suffix = path ? "/" + path : "";
    return (
      base +
      "/" +
      root +
      suffix +
      ".json?auth=" +
      encodeURIComponent(token || "")
    );
  }

  function createFirebaseAuthClient(apiKey, refreshStorageKey) {
    let idToken = "";
    let refreshToken = "";
    let userId = "";
    let expireAtMs = 0;

    function applyTokenPayload(payload) {
      if (!payload || typeof payload !== "object") return;
      idToken = String(payload.idToken || payload.id_token || "").trim();
      refreshToken = String(
        payload.refreshToken || payload.refresh_token || refreshToken || ""
      ).trim();
      userId = String(payload.localId || payload.user_id || userId || "").trim();
      const expiresIn = Number(payload.expiresIn || payload.expires_in || 3600);
      expireAtMs = Date.now() + Math.max(60, expiresIn) * 1000;

      if (refreshToken) {
        try {
          localStorage.setItem(refreshStorageKey, refreshToken);
        } catch (_) {
          // Ignore storage write errors.
        }
      }
    }

    function hasValidIdToken() {
      return Boolean(idToken) && Date.now() < expireAtMs - 60000;
    }

    async function signInAnonymous() {
      const response = await fetch(
        "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" +
          encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ returnSecureToken: true }),
        }
      );
      if (!response.ok) {
        let detail = "";
        try {
          detail = await response.text();
        } catch (_) {
          detail = "";
        }
        throw new Error(
          "Anonymous auth failed (status " +
            response.status +
            (detail ? ", " + sanitizeFirebaseErrorDetail(detail) : "") +
            ")"
        );
      }

      const payload = await response.json();
      applyTokenPayload(payload);
    }

    async function refreshIdToken() {
      let token = refreshToken;
      if (!token) {
        try {
          token = String(localStorage.getItem(refreshStorageKey) || "");
        } catch (_) {
          token = "";
        }
      }

      if (!token) {
        await signInAnonymous();
        return;
      }

      const response = await fetch(
        "https://securetoken.googleapis.com/v1/token?key=" +
          encodeURIComponent(apiKey),
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body:
            "grant_type=refresh_token&refresh_token=" + encodeURIComponent(token),
        }
      );

      if (!response.ok) {
        await signInAnonymous();
        return;
      }

      const payload = await response.json();
      applyTokenPayload(payload);
    }

    return {
      async getIdToken(forceRefresh) {
        if (!forceRefresh && hasValidIdToken()) {
          return idToken;
        }
        await refreshIdToken();
        if (!idToken) {
          throw new Error("No Firebase id token available.");
        }
        return idToken;
      },
      getUserId() {
        return userId || "anonymous";
      },
    };
  }

  function startRemoteSync(intervalMs) {
    stopRemoteSync();
    remoteSyncTimer = window.setInterval(function () {
      syncRemoteStateSilently();
    }, intervalMs);
  }

  function stopRemoteSync() {
    if (!remoteSyncTimer) return;
    window.clearInterval(remoteSyncTimer);
    remoteSyncTimer = null;
  }

  async function syncRemoteStateSilently() {
    if (storeMode !== "remote") return;
    try {
      const persisted = await readRemoteState();
      applyPersistedState(persisted);
      renderAll();
    } catch (_) {
      // Keep current UI state on transient sync errors.
    }
  }

  function applyPersistedState(persisted) {
    const incomingShops = Array.isArray(persisted.shops) ? persisted.shops : [];
    const incomingRatings = Array.isArray(persisted.ratings)
      ? persisted.ratings
      : [];
    const incomingReviews = Array.isArray(persisted.reviews)
      ? persisted.reviews
      : [];

    state.shops = mergeShops(seedShops.concat(incomingShops));
    const validShopIds = new Set(
      state.shops.map(function (shop) {
        return shop.id;
      })
    );
    state.ratings = normalizeRatings(incomingRatings).filter(function (rating) {
      return validShopIds.has(rating.shop_id);
    });
    state.reviews = normalizeReviews(incomingReviews).filter(function (review) {
      return validShopIds.has(review.shop_id);
    });

    saveLocalState();
  }

  function readLocalState() {
    try {
      const raw = localStorage.getItem(boardLocalStorageKey);
      if (!raw) return { shops: [], ratings: [], reviews: [] };
      const parsed = JSON.parse(raw);
      return {
        shops: Array.isArray(parsed.shops) ? parsed.shops : [],
        ratings: Array.isArray(parsed.ratings) ? parsed.ratings : [],
        reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      };
    } catch (_) {
      return { shops: [], ratings: [], reviews: [] };
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(
        boardLocalStorageKey,
        JSON.stringify({
          shops: state.shops,
          ratings: state.ratings,
          reviews: state.reviews,
        })
      );
    } catch (_) {
      // Ignore storage errors to keep UI responsive.
    }
  }

  function normalizeAreas(rawAreas) {
    const normalized = [];
    const rawById = {};

    if (Array.isArray(rawAreas)) {
      rawAreas.forEach(function (entry) {
        if (!entry || typeof entry !== "object") return;
        const id = toCleanId(entry.id);
        if (!id) return;
        rawById[id] = entry;
      });
    }

    REQUIRED_AREAS.forEach(function (requiredArea) {
      const incoming = rawById[requiredArea.id] || {};
      normalized.push({
        id: requiredArea.id,
        name:
          typeof incoming.name === "string" && incoming.name.trim()
            ? incoming.name.trim()
            : requiredArea.name,
        shops: Array.isArray(incoming.shops) ? incoming.shops : [],
      });
    });

    return normalized;
  }

  function buildSeedShops(areasList) {
    const shops = [];
    areasList.forEach(function (area) {
      area.shops.forEach(function (shop) {
        const normalized = normalizeShop(shop, area.id);
        if (normalized) shops.push(normalized);
      });
    });
    return mergeShops(shops);
  }

  function normalizeRemoteCollection(payload, includeIdFromKey) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== "object") return [];
    return Object.keys(payload)
      .map(function (key) {
        const item = payload[key];
        if (!item || typeof item !== "object") return null;
        const copy = Object.assign({}, item);
        if (includeIdFromKey && !copy.id) {
          copy.id = key;
        }
        return copy;
      })
      .filter(Boolean);
  }

  function mergeShops(shops) {
    const seen = {};
    const merged = [];

    shops.forEach(function (shop) {
      const normalized = normalizeShop(shop, shop && shop.area_id);
      if (!normalized) return;
      if (seen[normalized.id]) return;
      seen[normalized.id] = true;
      merged.push(normalized);
    });

    return merged;
  }

  function normalizeShop(raw, fallbackAreaId) {
    if (!raw || typeof raw !== "object") return null;

    const areaId = resolveAreaId(raw.area_id || fallbackAreaId);
    const name = cleanText(raw.name, 40);
    if (!name) return null;

    const id = toCleanId(raw.id) || createId("shop");
    return {
      id: id,
      name: name,
      area_id: areaId,
      note: cleanText(raw.note, 100),
      created_by: cleanText(raw.created_by, 30),
      created_by_uid: cleanText(raw.created_by_uid, 50),
      created_at:
        typeof raw.created_at === "string" && raw.created_at
          ? raw.created_at
          : new Date().toISOString(),
    };
  }

  function normalizeRatings(ratings) {
    if (!Array.isArray(ratings)) return [];
    const normalized = [];
    ratings.forEach(function (entry) {
      if (!entry || typeof entry !== "object") return;
      const shopId = cleanText(entry.shop_id || entry.shopId, 80);
      const score = Number(entry.score);
      if (!shopId || !Number.isFinite(score)) return;
      const rounded = Math.round(score);
      if (rounded < 1 || rounded > 5) return;

      normalized.push({
        id: toCleanId(entry.id) || createId("rating"),
        shop_id: shopId,
        score: rounded,
        reviewer: cleanText(entry.reviewer || entry.user, 30),
        reviewer_uid: cleanText(entry.reviewer_uid || entry.user_uid, 50),
        created_at:
          typeof entry.created_at === "string" && entry.created_at
            ? entry.created_at
            : new Date().toISOString(),
      });
    });
    return normalized;
  }

  function normalizeReviews(reviews) {
    if (!Array.isArray(reviews)) return [];
    const normalized = [];

    reviews.forEach(function (entry) {
      if (!entry || typeof entry !== "object") return;
      const shopId = cleanText(entry.shop_id || entry.shopId, 80);
      const comment = cleanMultilineText(
        entry.comment || entry.review || "",
        300
      );
      if (!shopId || !comment) return;

      normalized.push({
        id: toCleanId(entry.id) || createId("review"),
        shop_id: shopId,
        recommended_item: cleanText(
          entry.recommended_item || entry.recommendedItem || entry.dish || "",
          40
        ),
        comment: comment,
        reviewer: cleanText(entry.reviewer || entry.user || "", 30),
        reviewer_uid: cleanText(entry.reviewer_uid || entry.user_uid || "", 50),
        created_at:
          typeof entry.created_at === "string" && entry.created_at
            ? entry.created_at
            : new Date().toISOString(),
      });
    });

    return normalized;
  }

  function resolveAreaId(candidate) {
    const clean = toCleanId(candidate);
    if (clean && areaMap[clean]) return clean;
    return REQUIRED_AREAS[0].id;
  }

  function toCleanId(value) {
    if (typeof value !== "string") return "";
    return value.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  }

  function cleanText(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.trim().replace(/\s+/g, " ").slice(0, maxLength);
  }

  function cleanMultilineText(value, maxLength) {
    if (typeof value !== "string") return "";
    const normalized = value
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return normalized.slice(0, maxLength).trim();
  }

  function createId(prefix) {
    return (
      prefix +
      "-" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 7)
    );
  }

  function clampNumber(value, min, max, fallback) {
    if (!Number.isFinite(value)) return fallback;
    if (value < min) return min;
    if (value > max) return max;
    return Math.floor(value);
  }

  function buildStats() {
    const stats = {};
    state.shops.forEach(function (shop) {
      stats[shop.id] = { sum: 0, count: 0 };
    });

    state.ratings.forEach(function (rating) {
      if (!stats[rating.shop_id]) return;
      stats[rating.shop_id].sum += rating.score;
      stats[rating.shop_id].count += 1;
    });
    return stats;
  }

  function getSortedShops(stats) {
    return state.shops
      .slice()
      .sort(function (a, b) {
        const aBucket = stats[a.id];
        const bBucket = stats[b.id];
        const aAvg = aBucket.count ? aBucket.sum / aBucket.count : -1;
        const bAvg = bBucket.count ? bBucket.sum / bBucket.count : -1;

        if (bAvg !== aAvg) return bAvg - aAvg;
        if (bBucket.count !== aBucket.count) return bBucket.count - aBucket.count;
        return a.name.localeCompare(b.name, "zh-Hans-CN");
      });
  }

  function formatAvg(bucket) {
    if (!bucket || !bucket.count) return "--";
    return (bucket.sum / bucket.count).toFixed(2);
  }

  function renderAll() {
    renderMode();
    renderShopSelects();
    renderRankingTable();
    renderAreaGrid();
    renderReviewFilter();
    renderReviewList();
  }

  function renderMode() {
    if (!ui.mode) return;
    ui.mode.className =
      "food-board-mode " + (storeMode === "remote" ? "is-remote" : "is-local");
    ui.mode.textContent = storeModeMessage;
  }

  function renderRankingTable() {
    if (!ui.rankingBody) return;
    ui.rankingBody.innerHTML = "";

    const stats = buildStats();
    const ordered = getSortedShops(stats);

    if (!ordered.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.textContent = "No shops yet. Add one first.";
      row.appendChild(cell);
      ui.rankingBody.appendChild(row);
      return;
    }

    ordered.forEach(function (shop, index) {
      const row = document.createElement("tr");
      const bucket = stats[shop.id];
      const area = areaMap[shop.area_id];

      row.appendChild(createCell(String(index + 1)));
      row.appendChild(createCell(shop.name));
      row.appendChild(createCell(area ? area.name : shop.area_id));
      row.appendChild(createCell(formatAvg(bucket)));
      row.appendChild(createCell(String(bucket ? bucket.count : 0)));
      ui.rankingBody.appendChild(row);
    });
  }

  function createCell(text) {
    const cell = document.createElement("td");
    cell.textContent = text;
    return cell;
  }

  function renderShopSelects() {
    fillShopSelect(ui.ratingShop, "Please add a shop first.");
    fillShopSelect(ui.reviewShop, "Please add a shop first.");
  }

  function fillShopSelect(selectEl, emptyLabel) {
    if (!selectEl) return;

    const previous = cleanText(selectEl.value, 80);
    selectEl.innerHTML = "";

    areas.forEach(function (area) {
      const group = document.createElement("optgroup");
      group.label = area.name;

      state.shops
        .filter(function (shop) {
          return shop.area_id === area.id;
        })
        .sort(function (a, b) {
          return a.name.localeCompare(b.name, "zh-Hans-CN");
        })
        .forEach(function (shop) {
          const option = document.createElement("option");
          option.value = shop.id;
          option.textContent = shop.name;
          group.appendChild(option);
        });

      if (group.children.length) {
        selectEl.appendChild(group);
      }
    });

    if (!selectEl.options.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = emptyLabel;
      selectEl.appendChild(option);
      return;
    }

    const hasPrevious = Array.prototype.some.call(
      selectEl.options,
      function (option) {
        return option.value === previous;
      }
    );
    if (hasPrevious) {
      selectEl.value = previous;
    }
  }

  function renderReviewFilter() {
    if (!ui.reviewFilter) return;

    const previous = cleanText(ui.reviewFilter.value, 80) || REVIEW_FILTER_ALL;
    ui.reviewFilter.innerHTML = "";

    const allOption = document.createElement("option");
    allOption.value = REVIEW_FILTER_ALL;
    allOption.textContent = "All shops";
    ui.reviewFilter.appendChild(allOption);

    state.shops
      .slice()
      .sort(function (a, b) {
        if (a.area_id !== b.area_id) {
          return String(a.area_id).localeCompare(String(b.area_id), "en");
        }
        return a.name.localeCompare(b.name, "zh-Hans-CN");
      })
      .forEach(function (shop) {
        const option = document.createElement("option");
        option.value = shop.id;
        const areaName = areaMap[shop.area_id] ? areaMap[shop.area_id].name : "";
        option.textContent = areaName
          ? shop.name + " (" + areaName + ")"
          : shop.name;
        ui.reviewFilter.appendChild(option);
      });

    const hasPrevious = Array.prototype.some.call(
      ui.reviewFilter.options,
      function (option) {
        return option.value === previous;
      }
    );
    ui.reviewFilter.value = hasPrevious ? previous : REVIEW_FILTER_ALL;
  }

  function renderReviewList() {
    if (!ui.reviewList) return;
    ui.reviewList.innerHTML = "";

    const selectedShopId =
      ui.reviewFilter && ui.reviewFilter.value !== REVIEW_FILTER_ALL
        ? cleanText(ui.reviewFilter.value, 80)
        : "";
    const shopById = buildShopMap();

    const filtered = state.reviews
      .filter(function (review) {
        return !selectedShopId || review.shop_id === selectedShopId;
      })
      .slice()
      .sort(function (a, b) {
        return parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
      });

    if (!filtered.length) {
      const empty = document.createElement("li");
      empty.className = "food-review-empty";
      empty.textContent = "No reviews yet.";
      ui.reviewList.appendChild(empty);
      return;
    }

    filtered.forEach(function (review) {
      const item = document.createElement("li");
      item.className = "food-review-item";

      const head = document.createElement("div");
      head.className = "food-review-item-head";

      const shop = document.createElement("span");
      shop.className = "food-review-item-shop";
      const shopInfo = shopById[review.shop_id];
      shop.textContent = shopInfo ? shopInfo.name : review.shop_id;
      head.appendChild(shop);

      if (review.recommended_item) {
        const dish = document.createElement("span");
        dish.className = "food-review-item-dish";
        dish.textContent = review.recommended_item;
        head.appendChild(dish);
      }

      item.appendChild(head);

      const meta = document.createElement("p");
      meta.className = "food-review-item-meta";
      meta.textContent =
        "By " +
        (review.reviewer || "Anonymous") + " | " + formatDateTime(review.created_at);
      item.appendChild(meta);

      const text = document.createElement("p");
      text.className = "food-review-item-text";
      text.textContent = review.comment;
      item.appendChild(text);

      ui.reviewList.appendChild(item);
    });
  }

  function buildShopMap() {
    const map = {};
    state.shops.forEach(function (shop) {
      map[shop.id] = shop;
    });
    return map;
  }

  function parseTimestamp(value) {
    if (typeof value !== "string") return 0;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }

  function formatDateTime(value) {
    const ts = parseTimestamp(value);
    if (!ts) return "--";
    try {
      return new Date(ts).toLocaleString();
    } catch (_) {
      return new Date(ts).toISOString();
    }
  }

  function renderAreaGrid() {
    if (!ui.areaGrid) return;
    ui.areaGrid.innerHTML = "";

    const stats = buildStats();
    areas.forEach(function (area) {
      const card = document.createElement("article");
      card.className = "food-area-card";

      const title = document.createElement("h3");
      title.textContent = area.name;
      card.appendChild(title);

      const list = document.createElement("ul");
      list.className = "food-area-shop-list";

      const shopsInArea = state.shops
        .filter(function (shop) {
          return shop.area_id === area.id;
        })
        .sort(function (a, b) {
          const aBucket = stats[a.id];
          const bBucket = stats[b.id];
          const aAvg = aBucket.count ? aBucket.sum / aBucket.count : -1;
          const bAvg = bBucket.count ? bBucket.sum / bBucket.count : -1;
          if (bAvg !== aAvg) return bAvg - aAvg;
          return a.name.localeCompare(b.name, "zh-Hans-CN");
        });

      if (!shopsInArea.length) {
        const empty = document.createElement("li");
        empty.className = "food-area-empty";
        empty.textContent = "No shops yet.";
        list.appendChild(empty);
      } else {
        shopsInArea.forEach(function (shop) {
          const bucket = stats[shop.id];
          const item = document.createElement("li");
          item.className = "food-area-shop";

          const top = document.createElement("div");
          top.className = "food-area-shop-top";
          const name = document.createElement("strong");
          name.textContent = shop.name;
          top.appendChild(name);

          const quickRate = document.createElement("button");
          quickRate.type = "button";
          quickRate.className = "food-quick-rate-btn";
          quickRate.setAttribute("data-shop-id", shop.id);
          quickRate.textContent = "Rate";
          top.appendChild(quickRate);
          item.appendChild(top);

          const meta = document.createElement("p");
          meta.className = "food-area-shop-meta";
          meta.textContent =
            "Avg " + formatAvg(bucket) + " | Votes " + String(bucket ? bucket.count : 0);
          item.appendChild(meta);

          if (shop.note) {
            const note = document.createElement("p");
            note.className = "food-area-shop-note";
            note.textContent = shop.note;
            item.appendChild(note);
          }

          list.appendChild(item);
        });
      }

      card.appendChild(list);
      ui.areaGrid.appendChild(card);
    });
  }

  function hydrateAreaSelect() {
    if (!ui.addShopArea) return;
    ui.addShopArea.innerHTML = "";
    areas.forEach(function (area) {
      const option = document.createElement("option");
      option.value = area.id;
      option.textContent = area.name;
      ui.addShopArea.appendChild(option);
    });
  }

  function bindEvents() {
    if (ui.ratingForm) {
      ui.ratingForm.addEventListener("submit", async function (event) {
        event.preventDefault();
        clearMessage(ui.ratingMessage);

        const shopId = cleanText(ui.ratingShop.value, 80);
        const score = Number(ui.ratingScore.value);
        const reviewer = cleanText(ui.ratingUser.value, 30);
        const shopExists = state.shops.some(function (shop) {
          return shop.id === shopId;
        });

        if (!shopExists) {
          setMessage(ui.ratingMessage, "Please choose a valid shop.", "error");
          return;
        }
        if (!Number.isInteger(score) || score < 1 || score > 5) {
          setMessage(ui.ratingMessage, "Score must be between 1 and 5.", "error");
          return;
        }

        const newRating = {
          id: createId("rating"),
          shop_id: shopId,
          score: score,
          reviewer: reviewer,
          reviewer_uid:
            storeMode === "remote" && authClient ? authClient.getUserId() : "",
          created_at: new Date().toISOString(),
        };

        setFormDisabled(ui.ratingSubmit, true);
        try {
          if (storeMode === "remote") {
            await writeRemoteItem("ratings", newRating);
            await syncRemoteStateSilently();
          } else {
            state.ratings.push(newRating);
            saveLocalState();
            renderAll();
          }
          setMessage(ui.ratingMessage, "Rating submitted.", "success");
          ui.ratingForm.reset();
          ui.ratingScore.value = "5";
        } catch (_) {
          setMessage(ui.ratingMessage, "Submit failed. Try again later.", "error");
        } finally {
          setFormDisabled(ui.ratingSubmit, false);
        }
      });
    }

    if (ui.addShopForm) {
      ui.addShopForm.addEventListener("submit", async function (event) {
        event.preventDefault();
        clearMessage(ui.addShopMessage);

        const areaId = resolveAreaId(ui.addShopArea.value);
        const name = cleanText(ui.addShopName.value, 40);
        const owner = cleanText(ui.addShopOwner.value, 30);

        if (!name) {
          setMessage(ui.addShopMessage, "Please enter a shop name.", "error");
          return;
        }

        const duplicated = state.shops.some(function (shop) {
          return (
            shop.area_id === areaId &&
            shop.name.toLowerCase() === name.toLowerCase()
          );
        });
        if (duplicated) {
          setMessage(ui.addShopMessage, "This shop already exists in the area.", "error");
          return;
        }

        const newShop = {
          id: createId("shop"),
          name: name,
          area_id: areaId,
          created_by: owner,
          created_by_uid:
            storeMode === "remote" && authClient ? authClient.getUserId() : "",
          created_at: new Date().toISOString(),
        };

        setFormDisabled(ui.addShopSubmit, true);
        try {
          if (storeMode === "remote") {
            await writeRemoteItem("shops", newShop);
            await syncRemoteStateSilently();
          } else {
            state.shops.push(newShop);
            saveLocalState();
            renderAll();
          }
          setMessage(ui.addShopMessage, "Shop added.", "success");
          ui.addShopForm.reset();
          ui.addShopArea.value = areaId;
        } catch (_) {
          setMessage(ui.addShopMessage, "Add failed. Try again later.", "error");
        } finally {
          setFormDisabled(ui.addShopSubmit, false);
        }
      });
    }

    if (ui.reviewForm) {
      ui.reviewForm.addEventListener("submit", async function (event) {
        event.preventDefault();
        clearMessage(ui.reviewMessage);

        const shopId = cleanText(ui.reviewShop.value, 80);
        const recommendedItem = cleanText(ui.reviewDish.value, 40);
        const comment = cleanMultilineText(ui.reviewText.value, 300);
        const reviewer = cleanText(ui.reviewUser.value, 30);
        const shopExists = state.shops.some(function (shop) {
          return shop.id === shopId;
        });

        if (!shopExists) {
          setMessage(ui.reviewMessage, "Please choose a valid shop.", "error");
          return;
        }
        if (!comment) {
          setMessage(ui.reviewMessage, "Please write a review.", "error");
          return;
        }

        const newReview = {
          id: createId("review"),
          shop_id: shopId,
          recommended_item: recommendedItem,
          comment: comment,
          reviewer: reviewer,
          reviewer_uid:
            storeMode === "remote" && authClient ? authClient.getUserId() : "",
          created_at: new Date().toISOString(),
        };

        setFormDisabled(ui.reviewSubmit, true);
        try {
          if (storeMode === "remote") {
            await writeRemoteItem("reviews", newReview);
            await syncRemoteStateSilently();
          } else {
            state.reviews.push(newReview);
            saveLocalState();
            renderAll();
          }
          setMessage(ui.reviewMessage, "Review submitted.", "success");
          ui.reviewForm.reset();
          if (ui.reviewShop) ui.reviewShop.value = shopId;
          if (ui.reviewFilter) {
            ui.reviewFilter.value = shopId;
            renderReviewList();
          }
        } catch (_) {
          setMessage(
            ui.reviewMessage,
            "Submit failed. Try again later.",
            "error"
          );
        } finally {
          setFormDisabled(ui.reviewSubmit, false);
        }
      });
    }

    if (ui.reviewFilter) {
      ui.reviewFilter.addEventListener("change", function () {
        renderReviewList();
      });
    }

    if (ui.areaGrid) {
      ui.areaGrid.addEventListener("click", function (event) {
        const target = event.target;
        if (!target || !target.matches("button[data-shop-id]")) return;
        const shopId = target.getAttribute("data-shop-id");
        if (!shopId || !ui.ratingShop) return;
        ui.ratingShop.value = shopId;
        if (ui.reviewShop) ui.reviewShop.value = shopId;
        if (ui.reviewFilter) {
          ui.reviewFilter.value = shopId;
          renderReviewList();
        }

        const rateSection = document.getElementById("food-board-rate");
        if (rateSection) {
          rateSection.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
    }
  }

  function setFormDisabled(button, disabled) {
    if (!button) return;
    button.disabled = disabled;
  }

  function setMessage(element, text, type) {
    if (!element) return;
    element.className = "food-board-message is-" + type;
    element.textContent = text;
  }

  function clearMessage(element) {
    if (!element) return;
    element.className = "food-board-message";
    element.textContent = "";
  }

  function initSmoothAnchor() {
    document
      .querySelectorAll(".food-board-inline-toc a[href^='#']")
      .forEach(function (anchor) {
        anchor.addEventListener("click", function (event) {
          const href = anchor.getAttribute("href");
          if (!href) return;
          const target = document.querySelector(href);
          if (!target) return;
          event.preventDefault();
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
  }

  function sanitizeFirebaseErrorDetail(text) {
    if (!text || typeof text !== "string") return "";
    const compact = text.replace(/\s+/g, " ").trim();
    return compact.slice(0, 220);
  }

  function explainFirebaseError(error) {
    const raw = String((error && error.message) || "");
    const upper = raw.toUpperCase();

    if (upper.indexOf("OPERATION_NOT_ALLOWED") !== -1) {
      return "Anonymous auth is disabled.";
    }
    if (upper.indexOf("API_KEY_INVALID") !== -1) {
      return "api_key is invalid.";
    }
    if (upper.indexOf("PERMISSION_DENIED") !== -1) {
      return "Database rules denied access.";
    }
    if (upper.indexOf("STATUS 401") !== -1 || upper.indexOf("STATUS 403") !== -1) {
      return "Auth or rules blocked the request (401/403).";
    }
    if (upper.indexOf("FAILED TO FETCH") !== -1) {
      return "Network request failed.";
    }
    return "Initialization failed.";
  }

  function resolveStorageRoot(seedData) {
    const dataRoot =
      seedData &&
      seedData.firebase &&
      typeof seedData.firebase.data_root === "string"
        ? seedData.firebase.data_root
        : "fdu_food_ranking";
    const normalized = String(dataRoot)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/^_+|_+$/g, "");
    return normalized || "fdu_food_ranking";
  }
})();

