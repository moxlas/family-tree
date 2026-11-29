import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cardWidthFor } from '../accessibility';
import api from '../api';
import { buildGedcom } from '../gedcom';
import {
  GENERATION_ROW_HEIGHT,
  generationViewportHeight,
  generationWindowStart,
  visibleGenerationCount,
} from '../generationView';
import { useI18n } from '../i18n';
import { personOptionLabels } from '../personLabel';
import DeletePersonModal from './DeletePersonModal';
import GedcomModal from './GedcomModal';
import LanguageSwitcher from './LanguageSwitcher';
import PersonDetailsModal from './PersonDetailsModal';
import PersonModal from './PersonModal';
import SettingsModal from './SettingsModal';
import SpouseTreeComponent from './SpouseTreeComponent';
import TreesModal from './TreesModal';
import {
  bloodlinePersonIds,
  branchMemberIds,
  computeTreeStats,
  defaultHomePersonId,
  descendantIds,
  personRowMap,
  viewPeople,
} from '../treeView';
import { ZOOM_KEY, ZOOM_RESET, ZOOM_STEP, readZoom, writeZoom } from '../zoom';

const ACTIVE_TREE_KEY = 'familyTreeActiveTree';
const COLLAPSED_KEY = 'familyTreeCollapsedPeople';
const HERO_COLLAPSED_KEY = 'familyTreeHeroCollapsed';

function readCollapsed() {
  try {
    const parsed = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function initials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return (
    parts
      .slice(0, 2)
      .map((part) => part.charAt(0))
      .join('')
      .toUpperCase() || '?'
  );
}

export default function TreePage({
  user,
  onLogout,
  onTokenUpdate,
  onUserUpdate,
}) {
  const { t, tn, translateApiError, language } = useI18n();
  const guideUrl = `${process.env.PUBLIC_URL || ''}/readme/${
    language === 'lt' ? 'lt' : 'en'
  }/index.html`;
  const [trees, setTrees] = useState([]);
  const [treesLoading, setTreesLoading] = useState(true);
  const [activeTreeId, setActiveTreeId] = useState(() => {
    try {
      return localStorage.getItem(ACTIVE_TREE_KEY) || '';
    } catch (_error) {
      return '';
    }
  });
  const [families, setFamilies] = useState([]);
  const [people, setPeople] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState(null);
  const [detailsPerson, setDetailsPerson] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [zoom, setZoom] = useState(() =>
    readZoom(
      ZOOM_KEY,
      typeof window === 'undefined' ? undefined : window.innerWidth
    )
  );
  const zoomRef = useRef(zoom);
  const [generationDepth, setGenerationDepth] = useState(() => {
    try {
      return localStorage.getItem('familyTreeGenerationDepth') || 'auto';
    } catch (_error) {
      return 'auto';
    }
  });
  const [measuredRowHeight, setMeasuredRowHeight] = useState(
    GENERATION_ROW_HEIGHT
  );
  const [centreSignal, setCentreSignal] = useState(0);
  const [centreOverride, setCentreOverride] = useState('');
  const centreOverrideDoneRef = useRef('');
  const [treesOpen, setTreesOpen] = useState(false);
  const [gedcomOpen, setGedcomOpen] = useState(false);
  const [focusId, setFocusId] = useState('');
  const [collapsedByTree, setCollapsedByTree] = useState(readCollapsed);
  const [heroCollapsed, setHeroCollapsed] = useState(() => {
    try {
      const stored = localStorage.getItem(HERO_COLLAPSED_KEY);
      if (stored === '1') return true;
      if (stored === '0') return false;
      // No explicit choice yet: on a phone the banner would push the tree far
      // below the fold, so start it collapsed there.
      return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 720px)').matches
      );
    } catch (_error) {
      return false;
    }
  });
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef(null);
  const translateErrorRef = useRef(translateApiError);
  const bloodlineOnly = Boolean(user.settings?.bloodlineOnly);
  const showFormerSpouses = user.settings?.showFormerSpouses !== false;
  const scrollRef = useRef(null);
  const dragState = useRef({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
  });
  const suppressClickRef = useRef(false);

  const handleRowHeights = useCallback((heights) => {
    const tallest = Math.max(
      GENERATION_ROW_HEIGHT,
      ...Object.values(heights || {})
    );
    setMeasuredRowHeight((current) =>
      Math.abs(current - tallest) < 0.5 ? current : tallest
    );
  }, []);

  const resetCentreOverride = useCallback(() => {
    centreOverrideDoneRef.current = '';
    setCentreOverride('');
  }, []);

  const focusPerson = useCallback(
    (personId) => {
      resetCentreOverride();
      setFocusId(personId);
    },
    [resetCentreOverride]
  );

  useEffect(() => {
    translateErrorRef.current = translateApiError;
  }, [translateApiError]);

  const toggleHero = useCallback(() => {
    setHeroCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(HERO_COLLAPSED_KEY, next ? '1' : '0');
      } catch (_error) {
        // Ignore storage failures; the banner still collapses for this session.
      }
      return next;
    });
  }, []);

  const changeZoom = useCallback((next) => {
    const requested = typeof next === 'function' ? next(zoomRef.current) : next;
    const value = writeZoom(ZOOM_KEY, requested);
    if (value == null) return;
    zoomRef.current = value;
    setZoom(value);
  }, []);

  const activeTree = useMemo(
    () => trees.find((tree) => tree.id === activeTreeId) || null,
    [activeTreeId, trees]
  );

  const loadTrees = useCallback(async ({ quiet = false, preferredId = '' } = {}) => {
    if (!quiet) setTreesLoading(true);

    try {
      const response = await api.get('/trees');
      const list = response.data || [];
      setTrees(list);
      setActiveTreeId((current) => {
        let stored = '';
        try {
          stored = localStorage.getItem(ACTIVE_TREE_KEY) || '';
        } catch (_error) {
          stored = '';
        }

        const wanted = preferredId || current || stored;
        if (wanted && list.some((tree) => tree.id === wanted)) return wanted;
        return list[0]?.id || '';
      });
      return list;
    } catch (requestError) {
      setError(translateErrorRef.current(requestError, 'errors.loadTrees'));
      return [];
    } finally {
      if (!quiet) setTreesLoading(false);
    }
  }, []);

  const loadPeople = useCallback(
    async ({ quiet = false } = {}) => {
      if (!activeTreeId) {
        setPeople([]);
        setLoading(false);
        return;
      }

      if (!quiet) setLoading(true);
      setError('');

      try {
        const response = await api.get('/people', {
          params: { treeId: activeTreeId },
        });
        setPeople(response.data);
      } catch (requestError) {
        setError(translateErrorRef.current(requestError, 'errors.loadTree'));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [activeTreeId]
  );

  const loadFamilies = useCallback(async () => {
    if (!activeTreeId) {
      setFamilies([]);
      return;
    }

    try {
      const response = await api.get('/families', {
        params: { treeId: activeTreeId },
      });
      setFamilies(response.data || []);
    } catch (_error) {
      setFamilies([]);
    }
  }, [activeTreeId]);

  useEffect(() => {
    loadTrees();
  }, [loadTrees]);

  useEffect(() => {
    if (!treesLoading) {
      loadPeople();
      loadFamilies();
    }
  }, [treesLoading, loadPeople, loadFamilies]);

  useEffect(() => {
    if (!activeTreeId) return;
    try {
      localStorage.setItem(ACTIVE_TREE_KEY, activeTreeId);
    } catch (_error) {
      // Switching trees still works for this session when storage is blocked.
    }
  }, [activeTreeId]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const fallbackHomePersonId = useMemo(
    () => defaultHomePersonId(people, families),
    [people, families]
  );

  const deleteDescendantCount = useMemo(
    () =>
      deleteTarget
        ? descendantIds(people, families, deleteTarget.id).size
        : 0,
    [deleteTarget, people, families]
  );

  const homePersonId = useMemo(() => {
    const stored = activeTree?.homePersonId ? String(activeTree.homePersonId) : '';
    if (stored && people.some((person) => String(person.id) === stored)) {
      return stored;
    }
    return fallbackHomePersonId;
  }, [activeTree, people, fallbackHomePersonId]);

  // The selector controls how many generation rows are visible at once. It
  // must not remove generations from the scene; the rest stay reachable by
  // scrolling the tree viewport.
  const visibleGenerations = useMemo(
    () => visibleGenerationCount(generationDepth, zoom),
    [generationDepth, zoom]
  );
  const viewportHeight = generationViewportHeight(
    visibleGenerations,
    measuredRowHeight
  );

  const bloodlinePeople = useMemo(() => {
    if (!homePersonId) return people;
    const ids = bloodlinePersonIds(people, families, homePersonId);
    return people.filter((person) => ids.has(String(person.id)));
  }, [people, families, homePersonId]);

  const displayPeople = bloodlineOnly ? bloodlinePeople : people;

  const collapsedPersonIds = useMemo(
    () => (activeTreeId && collapsedByTree[activeTreeId]) || [],
    [activeTreeId, collapsedByTree]
  );

  const view = useMemo(
    () =>
      viewPeople(people, families, {
        focusId,
        homePersonId,
        collapsedPersonIds,
      }),
    [people, families, focusId, homePersonId, collapsedPersonIds]
  );

  // Same one-based rows the canvas draws, so details and pickers agree with
  // the tree on screen.
  const rowByPersonId = useMemo(
    () => personRowMap(view.people, view.families, focusId || homePersonId),
    [view, focusId, homePersonId]
  );

  // Direct children per person, used by the card's hide-children control.
  // Only the person's own children count, never a co-parent's other children.
  const childrenByPerson = useMemo(() => {
    const map = new Map();
    families.forEach((family) => {
      const children = family.children || [];
      if (!children.length) return;
      [family.husband, family.wife].forEach((parentId) => {
        if (!parentId) return;
        const key = String(parentId);
        if (!map.has(key)) map.set(key, new Set());
        children.forEach((childId) => map.get(key).add(String(childId)));
      });
    });
    return map;
  }, [families]);

  const branchFlagsById = useMemo(() => {
    // The branch button is only highlighted when opening the branch reveals
    // people that the current main tree does not already show.
    const base = viewPeople(people, families, { homePersonId });
    const baseIds = new Set(base.people.map((person) => String(person.id)));
    const flags = new Map();

    people.forEach((entry) => {
      const id = String(entry.id);
      const revealsMore = branchMemberIds(people, families, id).some(
        (memberId) => !baseIds.has(String(memberId))
      );
      flags.set(id, { hasBranch: revealsMore });
    });

    return flags;
  }, [people, families, homePersonId]);

  const homePersonOptions = useMemo(
    () =>
      [...people].sort((first, second) => {
        const firstLabel = `${first.firstName} ${first.lastName}`.trim();
        const secondLabel = `${second.firstName} ${second.lastName}`.trim();
        return firstLabel.localeCompare(secondLabel, undefined, {
          sensitivity: 'base',
        });
      }),
    [people]
  );

  const focusedPerson = focusId
    ? people.find((entry) => String(entry.id) === String(focusId)) || null
    : null;

  // A branch only exists while its person does. If the focused person is
  // deleted or the tree is replaced, leave the branch instead of silently
  // falling back to the home-person tree.
  useEffect(() => {
    if (!focusId || !people.length) return;
    if (!people.some((entry) => String(entry.id) === String(focusId))) {
      setFocusId('');
    }
  }, [focusId, people]);

  // The bloodline-only view has no branch button, so it cannot show a branch.
  useEffect(() => {
    if (bloodlineOnly) focusPerson('');
  }, [bloodlineOnly, focusPerson]);

  // Put a newly added card, the focused card, or the home card in the middle
  // of the tree viewport once the scene has rendered. The branch lays out in
  // a few passes, so keep re-centring until the card stays put for a frame.
  // A consumed override stays as the target so later renders cannot make the
  // effect fall back to the home person and snap the view away from the new card.
  const overrideId = centreOverride ? String(centreOverride) : '';
  const centreTargetId = overrideId || focusId || homePersonId;
  const skipConsumedOverride =
    Boolean(overrideId) && centreOverrideDoneRef.current === overrideId;

  useEffect(() => {
    if (skipConsumedOverride) return undefined;
    if (!centreTargetId || !people.length) return undefined;

    let frame = 0;
    let attempts = 0;
    let stable = 0;
    let cancelled = false;
    const targetId = String(centreTargetId);

    const finishOverride = () => {
      if (overrideId) centreOverrideDoneRef.current = overrideId;
    };

    const centre = () => {
      if (cancelled) return;
      attempts += 1;

      const scroll = scrollRef.current;
      const card = scroll?.querySelector(
        `[data-person-id="${targetId.replace(/"/g, '\\"')}"]`
      );

      if (!scroll || !card) {
        if (attempts < 40) frame = window.requestAnimationFrame(centre);
        else finishOverride();
        return;
      }

      const viewport = scroll.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      const deltaX =
        rect.left + rect.width / 2 - (viewport.left + viewport.width / 2);

      // When the viewport is generation-capped, move to a whole generation
      // window instead of centring the card halfway between two rows. This
      // keeps exactly the selected number of full rows visible.
      let desiredScrollTop = null;
      if (viewportHeight != null) {
        const rows = [...scroll.querySelectorAll('.spouse-generation')];
        const targetRow = card.closest('.spouse-generation');
        const rowIndex = rows.indexOf(targetRow);
        if (rowIndex >= 0) {
          const start = generationWindowStart(
            rowIndex,
            rows.length,
            visibleGenerations
          );
          desiredScrollTop = rows[start]?.offsetTop ?? null;
        }
      }

      const deltaY =
        desiredScrollTop == null
          ? rect.top + rect.height / 2 - (viewport.top + viewport.height / 2)
          : desiredScrollTop - scroll.scrollTop;

      if (Math.abs(deltaX) < 2 && Math.abs(deltaY) < 2) {
        stable += 1;
      } else {
        stable = 0;
        // Scroll only the tree viewport so the page header stays in place.
        scroll.scrollLeft += deltaX;
        scroll.scrollTop += deltaY;
      }

      if (stable >= 2) {
        finishOverride();
        return;
      }
      if (attempts < 40) {
        frame = window.requestAnimationFrame(centre);
      } else {
        finishOverride();
      }
    };

    frame = window.requestAnimationFrame(centre);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [
    centreTargetId,
    overrideId,
    skipConsumedOverride,
    people.length,
    bloodlineOnly,
    centreSignal,
    viewportHeight,
    visibleGenerations,
  ]);

  const toggleChildren = (person) => {
    const id = person ? String(person.id) : '';
    if (!id || !activeTreeId) return;

    setCollapsedByTree((current) => {
      const existing = new Set((current[activeTreeId] || []).map(String));
      if (existing.has(id)) existing.delete(id);
      else existing.add(id);
      const next = { ...current, [activeTreeId]: [...existing] };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch (_error) {
        // Collapsing still works for this session when storage is blocked.
      }
      return next;
    });
  };

  useEffect(() => {
    if (!accountMenuOpen) return undefined;
    const handlePointerDown = (event) => {
      if (!accountMenuRef.current?.contains(event.target)) {
        setAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setAccountMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountMenuOpen]);

  const stats = useMemo(
    () => computeTreeStats(displayPeople, families),
    [displayPeople, families]
  );

  const refreshCounts = useCallback(
    () => loadTrees({ quiet: true, preferredId: activeTreeId }),
    [activeTreeId, loadTrees]
  );

  const handleTreeCreated = (tree) => {
    setTrees((current) => [...current, tree]);
    setActiveTreeId(tree.id);
    setPeople([]);
    setLoading(true);
    setError('');
    focusPerson('');
  };

  const handleTreeUpdated = (tree) => {
    setTrees((current) =>
      current.map((entry) => (entry.id === tree.id ? tree : entry))
    );
  };

  const changeHomePerson = async (personId) => {
    if (!activeTreeId || !personId) return;

    setError('');
    try {
      const response = await api.put(`/trees/${activeTreeId}`, {
        homePersonId: personId,
      });
      handleTreeUpdated(response.data);
      focusPerson('');
      setNotice('notice.homePersonSet');
    } catch (requestError) {
      setError(translateApiError(requestError, 'errors.homePerson'));
    }
  };

  const handleTreeDeleted = (treeId) => {
    const remaining = trees.filter((entry) => entry.id !== treeId);
    setTrees(remaining);

    if (treeId === activeTreeId) {
      setActiveTreeId(remaining[0]?.id || '');
      setPeople([]);
      setLoading(true);
      focusPerson('');
    }
  };

  const handleSelectTree = (treeId) => {
    if (!treeId || treeId === activeTreeId) return;
    setActiveTreeId(treeId);
    setPeople([]);
    setLoading(true);
    setModal(null);
    setNotice('');
    setError('');
    focusPerson('');
  };

  const openCreate = (parentId = '') => {
    setModal({
      mode: 'create',
      person: null,
      parentId,
      spouseId: '',
      anchorPerson: null,
      relationship: null,
    });
  };

  const openAddChild = (person) => {
    setModal({
      mode: 'create',
      person: null,
      parentId: person.id,
      spouseId: '',
      anchorPerson: person,
      relationship: 'child',
    });
  };

  const openAddParent = (person) => {
    setModal({
      mode: 'create',
      person: null,
      parentId: '',
      spouseId: '',
      anchorPerson: person,
      relationship: 'parent',
    });
  };

  const openAddSibling = (person) => {
    setModal({
      mode: 'create',
      person: null,
      parentId: person.parentId ? String(person.parentId) : '',
      secondParentId: person.secondParentId
        ? String(person.secondParentId)
        : '',
      spouseId: '',
      anchorPerson: person,
      relationship: 'sibling',
    });
  };

  const openAddSpouse = (person) => {
    setModal({
      mode: 'create',
      person: null,
      parentId: '',
      spouseId: person.id,
      anchorPerson: person,
      relationship: 'spouse',
    });
  };

  const openEdit = (person) => {
    setModal({
      mode: 'edit',
      person,
      parentId: person.parentId ? String(person.parentId) : '',
      secondParentId: person.secondParentId ? String(person.secondParentId) : '',
      spouseId: '',
      anchorPerson: null,
      relationship: null,
    });
  };

  const savePerson = async (values) => {
    let created = null;

    if (modal.mode === 'edit') {
      await api.put(`/people/${modal.person.id}`, values);
    } else {
      const response = await api.post('/people', {
        ...values,
        treeId: activeTreeId,
      });
      created = response.data;

      if (
        modal.relationship === 'parent' &&
        modal.anchorPerson &&
        created?.id
      ) {
        const anchor = modal.anchorPerson;
        const anchorParentIds = [anchor.parentId, anchor.secondParentId]
          .filter(Boolean)
          .map(String);
        const parentUpdate = {};

        if (anchorParentIds.length === 0) {
          parentUpdate.parentId = created.id;
        } else if (anchorParentIds.length === 1) {
          parentUpdate.secondParentId = created.id;
        } else {
          const byId = new Map(
            people.map((entry) => [String(entry.id), entry])
          );
          const sameRoleId = anchorParentIds.find(
            (parentId) =>
              byId.get(parentId)?.gender === created.gender
          );

          if (
            sameRoleId &&
            String(anchor.parentId) === String(sameRoleId)
          ) {
            parentUpdate.parentId = created.id;
          } else {
            parentUpdate.secondParentId = created.id;
          }
        }

        await api.put(`/people/${anchor.id}`, {
          ...parentUpdate,
          treeId: activeTreeId,
        });
      }
    }

    setModal(null);
    setNotice(
      modal.mode === 'edit' ? 'notice.personUpdated' : 'notice.personAdded'
    );
    await Promise.all([
      loadPeople({ quiet: true }),
      loadFamilies(),
      refreshCounts(),
    ]);

    if (created?.id) {
      centreOverrideDoneRef.current = '';
      setCentreOverride(String(created.id));
      setCentreSignal((value) => value + 1);
    }
  };

  const requestDeletePerson = (person) => {
    setError('');
    setDeleteTarget(person);
  };

  const closeDeleteModal = useCallback(() => setDeleteTarget(null), []);

  const confirmDeletePerson = async (mode) => {
    const person = deleteTarget;
    if (!person) return;

    setDeleteTarget(null);
    setError('');
    try {
      await api.delete(`/people/${person.id}`, {
        params: {
          treeId: activeTreeId,
          ...(mode === 'keep' ? { keepChildren: true } : {}),
        },
      });
      setNotice(
        mode === 'keep'
          ? 'notice.personDeletedChildrenKept'
          : 'notice.personDeleted'
      );
      await Promise.all([
        loadPeople({ quiet: true }),
        loadFamilies(),
        refreshCounts(),
      ]);
    } catch (requestError) {
      setError(translateApiError(requestError, 'errors.deletePerson'));
    }
  };

  const loadDemo = async () => {
    if (people.length > 0 && !window.confirm(t('confirm.demo'))) {
      return;
    }

    setError('');
    try {
      const response = await api.post('/people/demo', {
        treeId: activeTreeId,
      });
      setPeople(response.data);
      setNotice('notice.demoLoaded');
      await Promise.all([loadFamilies(), refreshCounts()]);
    } catch (requestError) {
      setError(translateApiError(requestError, 'errors.loadDemo'));
    }
  };

  const exportGedcom = async () => {
    if (!activeTree || !people.length) return;

    let families = [];
    try {
      const familyResponse = await api.get('/families', {
        params: { treeId: activeTree.id },
      });
      families = familyResponse.data || [];
    } catch (_error) {
      families = [];
    }

    const text = buildGedcom(people, activeTree.name, families);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName =
      activeTree.name
        .replace(/[^\p{L}\p{N}._-]+/gu, '-')
        .replace(/^-+|-+$/g, '') || 'family-tree';

    link.href = url;
    link.download = `${safeName}.ged`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    setNotice('notice.gedcomExported');
  };

  const handleImported = () => {
    loadPeople({ quiet: true });
    loadFamilies();
    refreshCounts();
  };

  const handleTreeScrollMouseDown = (event) => {
    const container = scrollRef.current;
    if (!container) return;

    dragState.current = {
      active: true,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: container.scrollLeft,
      scrollTop: container.scrollTop,
    };
    container.style.cursor = 'grabbing';
  };

  const handleTreeScrollMouseMove = (event) => {
    const container = scrollRef.current;
    if (!container || !dragState.current.active) return;

    const deltaX = event.clientX - dragState.current.startX;
    const deltaY = event.clientY - dragState.current.startY;

    if (
      !dragState.current.moved &&
      (Math.abs(deltaX) > 4 || Math.abs(deltaY) > 4)
    ) {
      dragState.current.moved = true;
    }

    if (dragState.current.moved) {
      event.preventDefault();
      container.scrollLeft = dragState.current.scrollLeft - deltaX;
      container.scrollTop = dragState.current.scrollTop - deltaY;
    }
  };

  const finishTreeScrollDrag = () => {
    const container = scrollRef.current;
    if (!container) return;

    if (dragState.current.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 80);
    }

    dragState.current.active = false;
    dragState.current.moved = false;
    container.style.cursor = '';
  };

  const handleTreeScrollWheel = (event) => {
    const container = scrollRef.current;
    if (!container) return;

    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const delta = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
      changeZoom((value) => value + delta);
      return;
    }

    if (event.shiftKey) {
      container.scrollLeft += event.deltaY;
    } else {
      container.scrollTop += event.deltaY;
    }
    event.preventDefault();
  };

  const personLabels = useMemo(
    () => personOptionLabels(people, families, t, rowByPersonId),
    [people, families, t, rowByPersonId]
  );

  const busy = treesLoading || loading;

  const accessibilityClass = [
    user?.settings?.textSize && user.settings.textSize !== 'normal'
      ? `a11y-${user.settings.textSize}`
      : '',
    user?.settings?.highContrast ? 'a11y-high-contrast' : '',
    user?.settings?.reducedMotion ? 'a11y-reduced-motion' : '',
  ]
    .filter(Boolean)
    .join(' ');

  // The CSS variable sizes the cards and this same value drives the canvas
  // layout, so both change together with the accessibility setting.
  const cardWidth = cardWidthFor(user?.settings?.textSize);

  return (
    <div
      className={`app-shell ${accessibilityClass}`.trim()}
      style={{ '--card-width': `${cardWidth}px` }}
    >
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-lockup compact">
            <span className="brand-icon" aria-hidden="true">
              <svg viewBox="0 0 32 32" role="presentation">
                <path
                  d="M16 28V17M16 20c-5 0-8-3-8-7M16 22c5 0 8-3 8-7"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeWidth="2.2"
                />
                <circle cx="16" cy="12" r="5" fill="currentColor" />
                <circle cx="8" cy="13" r="3.5" fill="currentColor" />
                <circle cx="24" cy="15" r="4" fill="currentColor" />
              </svg>
            </span>
            <span>{t('app.title')}</span>
          </div>

          <div className="tree-switcher">
            <label className="tree-switcher-label" htmlFor="active-tree-select">
              {t('trees.active')}
            </label>
            <span className="tree-switcher-select">
              <select
                disabled={!trees.length}
                id="active-tree-select"
                onChange={(event) => handleSelectTree(event.target.value)}
                value={activeTreeId}
              >
                {trees.map((tree) => (
                  <option key={tree.id} value={tree.id}>
                    {tree.name}
                  </option>
                ))}
              </select>
              <span className="select-chevron" aria-hidden="true">
                ▾
              </span>
            </span>
            <button
              className="button secondary small"
              onClick={() => setTreesOpen(true)}
              type="button"
            >
              {t('trees.manage')}
            </button>
          </div>

          <div className="account-menu" ref={accountMenuRef}>
            <LanguageSwitcher />
            <button
              aria-expanded={accountMenuOpen}
              aria-haspopup="menu"
              className="account-chip"
              onClick={() => setAccountMenuOpen((value) => !value)}
              type="button"
            >
              <span className="account-avatar" aria-hidden="true">
                {initials(user.name)}
              </span>
              <span className="account-name">
                <span className="account-label">{t('tree.signedInAs')}</span>
                <strong>{user.name}</strong>
              </span>
              <span className="select-chevron" aria-hidden="true">
                ▾
              </span>
            </button>
            {accountMenuOpen && (
              <div className="account-dropdown" role="menu">
                <button
                  onClick={() => {
                    setAccountMenuOpen(false);
                    setSettingsOpen(true);
                  }}
                  role="menuitem"
                  type="button"
                >
                  <span aria-hidden="true" className="menu-icon">
                    ⚙
                  </span>
                  {t('settings.title')}
                </button>
                <a
                  className="account-guide-link"
                  href={guideUrl}
                  onClick={() => setAccountMenuOpen(false)}
                  rel="noopener noreferrer"
                  role="menuitem"
                  target="_blank"
                >
                  <span aria-hidden="true" className="menu-icon">
                    ◧
                  </span>
                  {t('common.guide')}
                </a>
                <div className="account-dropdown-divider" role="separator" />
                <button
                  className="danger"
                  onClick={onLogout}
                  role="menuitem"
                  type="button"
                >
                  <span aria-hidden="true" className="menu-icon">
                    ↪
                  </span>
                  {t('common.logout')}
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="workspace">
        <section className={`hero-panel${heroCollapsed ? ' is-collapsed' : ''}`}>
          <div>
            <p className="eyebrow">{t('tree.eyebrow')}</p>
            {!heroCollapsed && (
              <>
                <h1>{t('tree.heroTitle')}</h1>
                <p className="hero-copy">{t('tree.heroCopy')}</p>
              </>
            )}
          </div>
          {!heroCollapsed && (
            <div className="hero-actions">
              <button className="button glass" onClick={loadDemo} type="button">
                {t('tree.loadDemo')}
              </button>
              <button
                className="button glass"
                disabled={!activeTree}
                onClick={() => setGedcomOpen(true)}
                type="button"
              >
                {t('gedcom.import')}
              </button>
              <button
                className="button glass"
                disabled={!activeTree || !people.length}
                onClick={exportGedcom}
                type="button"
              >
                {t('gedcom.export')}
              </button>
            </div>
          )}
          <button
            aria-expanded={!heroCollapsed}
            aria-label={
              heroCollapsed ? t('tree.expandHero') : t('tree.collapseHero')
            }
            className={`hero-collapse-toggle${
              heroCollapsed ? ' is-full-strip' : ''
            }`}
            onClick={toggleHero}
            title={
              heroCollapsed ? t('tree.expandHero') : t('tree.collapseHero')
            }
            type="button"
          >
            <svg
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              viewBox="0 0 24 24"
            >
              {heroCollapsed ? (
                <path d="M6 10l6 6 6-6" />
              ) : (
                <path d="M6 14l6-6 6 6" />
              )}
            </svg>
          </button>
        </section>

        {notice && (
          <div className="alert success" role="status">
            {t(notice)}
          </div>
        )}
        {error && (
          <div className="alert error" role="alert">
            {error}
            <button
              aria-label={t('tree.dismissError')}
              className="alert-close"
              onClick={() => setError('')}
              type="button"
            >
              ×
            </button>
          </div>
        )}

        <section className="stats-row" aria-label={t('tree.heading')}>
          <div className="stat-card">
            <span className="stat-value">{displayPeople.length}</span>
            <span className="stat-label">{t('stats.people')}</span>
          </div>
          <div className="stat-card">
            <span className="stat-value">{stats.generations}</span>
            <span className="stat-label">
              {tn('stats.generations', stats.generations)}
            </span>
          </div>
          <div className="stat-card">
            <span className="stat-value">{stats.roots}</span>
            <span className="stat-label">
              {tn('stats.roots', stats.roots)}
            </span>
          </div>
        </section>

        {busy ? (
          <div className="panel-loading">
            <div className="loading-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <p>{t('tree.loading')}</p>
          </div>
        ) : people.length === 0 ? (
          <section className="empty-state">
            <div className="empty-icon" aria-hidden="true">
              <svg viewBox="0 0 64 64" role="presentation">
                <path
                  d="M32 56V33M32 41c-9 0-15-6-15-14M32 44c9 0 15-6 15-14"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeWidth="3"
                />
                <circle cx="32" cy="23" r="10" fill="currentColor" />
                <circle cx="15" cy="24" r="7" fill="currentColor" opacity="0.7" />
                <circle cx="49" cy="27" r="8" fill="currentColor" opacity="0.8" />
              </svg>
            </div>
            <h2>{t('empty.title')}</h2>
            <p>{t('empty.copy')}</p>
            <div className="empty-actions">
              <button
                className="button primary"
                onClick={() => openCreate('')}
                type="button"
              >
                {t('empty.addFirst')}
              </button>
              <button className="button secondary" onClick={loadDemo} type="button">
                {t('empty.explore')}
              </button>
              <button
                className="button secondary"
                disabled={!activeTree}
                onClick={() => setGedcomOpen(true)}
                type="button"
              >
                {t('gedcom.import')}
              </button>
            </div>
          </section>
        ) : (
          <section className="tree-panel" aria-label={t('tree.heading')}>
            <div className="tree-panel-heading">
              <div>
                <div className="tree-heading-title">
                  <h2>{t('tree.heading')}</h2>
                  <span className="mode-badge">
                    {bloodlineOnly
                      ? t('tree.modeBloodline')
                      : t('tree.modeSpouses')}
                  </span>
                </div>
                <p>
                  {bloodlineOnly
                    ? t('tree.headingHint')
                    : focusedPerson
                      ? t('branch.focusHint')
                      : `${t('tree.headingHintSpouses')} ${t('branch.fullTreeNote')}`}
                </p>
              </div>
              <div className="tree-heading-actions">
                <label
                  className="home-person-control"
                  title={t('tree.homePersonHint')}
                >
                  <span className="home-person-label">
                    {t('tree.homePerson')}
                  </span>
                  <span className="home-person-select">
                    <select
                      aria-label={t('tree.homePerson')}
                      disabled={!people.length}
                      onChange={(event) => changeHomePerson(event.target.value)}
                      value={homePersonId}
                    >
                      {homePersonOptions.map((person) => (
                        <option key={person.id} value={String(person.id)}>
                          {personLabels.get(person.id)}
                        </option>
                      ))}
                    </select>
                    <span className="select-chevron" aria-hidden="true">
                      ▾
                    </span>
                  </span>
                </label>
                <button
                  className="button secondary small"
                  onClick={() => openCreate('')}
                  type="button"
                >
                  <span aria-hidden="true">＋</span> {t('tree.addPerson')}
                </button>
              </div>
            </div>
            {!bloodlineOnly && focusedPerson && (
              <div className="focus-banner" role="status">
                <span>
                  {t('branch.focusBanner', {
                    name: `${focusedPerson.firstName} ${focusedPerson.lastName}`.trim(),
                  })}
                </span>
                <button
                  className="button ghost small"
                  onClick={() => focusPerson('')}
                  type="button"
                >
                  {t('branch.backToFull')}
                </button>
              </div>
            )}
            <div
              className="tree-scroll"
              onMouseDown={handleTreeScrollMouseDown}
              onMouseLeave={finishTreeScrollDrag}
              onMouseMove={handleTreeScrollMouseMove}
              onMouseUp={finishTreeScrollDrag}
              onWheel={handleTreeScrollWheel}
              ref={scrollRef}
              style={{
                cursor: 'grab',
                zoom,
                maxHeight:
                  viewportHeight == null ? undefined : `${viewportHeight}px`,
                overflowY: viewportHeight == null ? undefined : 'auto',
              }}
            >
              {bloodlineOnly ? (
                <SpouseTreeComponent
                  cardWidth={cardWidth}
                  families={families}
                  focusId=""
                  homePersonId={homePersonId}
                  pedigreePersonId={homePersonId}
                  onAddChild={(person) => openAddChild(person)}
                  onAddParent={(person) => openAddParent(person)}
                  onAddSibling={(person) => openAddSibling(person)}
                  onAddSpouse={(person) => openAddSpouse(person)}
                  onDelete={requestDeletePerson}
                  onEdit={openEdit}
                  onRowHeights={handleRowHeights}
                  onView={(person) => setDetailsPerson(person)}
                  people={bloodlinePeople}
                  suppressClickRef={suppressClickRef}
                  zoom={zoom}
                />
              ) : (
                <SpouseTreeComponent
                  branchFlagsById={branchFlagsById}
                  cardWidth={cardWidth}
                  childrenByPerson={childrenByPerson}
                  collapsedPersonIds={collapsedPersonIds}
                  families={view.families}
                  focusId={focusId}
                  homePersonId={homePersonId}
                  pedigreePersonId={focusId ? '' : homePersonId}
                  showFormerSpouses={showFormerSpouses}
                  onAddChild={(person) => openAddChild(person)}
                  onAddParent={(person) => openAddParent(person)}
                  onAddSibling={(person) => openAddSibling(person)}
                  onAddSpouse={openAddSpouse}
                  onDelete={requestDeletePerson}
                  onEdit={openEdit}
                  onFocus={(person) => focusPerson(String(person.id))}
                  onToggleChildren={toggleChildren}
                  onRowHeights={handleRowHeights}
                  onView={(person) => setDetailsPerson(person)}
                  people={view.people}
                  suppressClickRef={suppressClickRef}
                  zoom={zoom}
                />
              )}
            </div>
            <div className="tree-zoom-toolbar" aria-label={t('tree.zoom')}>
              <label className="home-person-control">
                <span className="home-person-label">{t('tree.generations')}</span>
                <span className="home-person-select">
                  <select
                    aria-label={t('tree.generations')}
                    onChange={(event) => {
                      const value = event.target.value;
                      setGenerationDepth(value);
                      try {
                        localStorage.setItem('familyTreeGenerationDepth', value);
                      } catch (_error) {
                        // Ignore storage errors.
                      }
                    }}
                    value={generationDepth}
                  >
                    <option value="auto">{t('tree.generationsAuto')}</option>
                    <option value="4">4</option>
                    <option value="6">6</option>
                    <option value="8">8</option>
                    <option value="0">{t('tree.generationsAll')}</option>
                  </select>
                  <span className="select-chevron" aria-hidden="true">▾</span>
                </span>
              </label>
              <div className="tree-zoom-controls">
                <button
                  className="button ghost small"
                  onClick={() => changeZoom((value) => value - ZOOM_STEP)}
                  type="button"
                >
                  −
                </button>
                <span className="zoom-level">{Math.round(zoom * 100)}%</span>
                <button
                  className="button ghost small"
                  onClick={() => changeZoom((value) => value + ZOOM_STEP)}
                  type="button"
                >
                  +
                </button>
                <button
                  className="button ghost small"
                  onClick={() => changeZoom(ZOOM_RESET)}
                  type="button"
                >
                  {t('tree.zoomReset')}
                </button>
              </div>
              <button
                className="button ghost small tree-centre-button"
                onClick={() => {
                  resetCentreOverride();
                  setCentreSignal((value) => value + 1);
                }}
                type="button"
              >
                {t('tree.centreView')}
              </button>
            </div>
          </section>
        )}
      </main>

      {detailsPerson && (
        <PersonDetailsModal
          families={families}
          onClose={() => setDetailsPerson(null)}
          onEdit={openEdit}
          people={people}
          person={detailsPerson}
          referenceKind={focusId ? 'branch' : 'home'}
          referencePersonId={focusId || homePersonId}
          rowByPersonId={rowByPersonId}
        />
      )}

      {deleteTarget && (
        <DeletePersonModal
          descendantCount={deleteDescendantCount}
          onCancel={closeDeleteModal}
          onConfirm={confirmDeletePerson}
          person={deleteTarget}
        />
      )}

      {modal && (
        <PersonModal
          anchorName={
            modal.anchorPerson
              ? `${modal.anchorPerson.firstName} ${modal.anchorPerson.lastName}`.trim()
              : ''
          }
          families={families}
          initialParentId={modal.parentId}
          initialSecondParentId={modal.secondParentId}
          initialSpouseId={modal.spouseId}
          mode={modal.mode}
          onClose={() => setModal(null)}
          onSubmit={savePerson}
          people={people}
          person={modal.person}
          relationship={modal.relationship}
          rowByPersonId={rowByPersonId}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          onClose={() => setSettingsOpen(false)}
          onTokenUpdate={onTokenUpdate}
          onUserUpdate={onUserUpdate}
          user={user}
        />
      )}

      {treesOpen && (
        <TreesModal
          activeTreeId={activeTreeId}
          onClose={() => setTreesOpen(false)}
          onCreated={handleTreeCreated}
          onDeleted={handleTreeDeleted}
          onSelect={handleSelectTree}
          onUpdated={handleTreeUpdated}
          trees={trees}
        />
      )}

      {gedcomOpen && activeTree && (
        <GedcomModal
          onClose={() => setGedcomOpen(false)}
          onImported={handleImported}
          tree={activeTree}
        />
      )}
    </div>
  );
}
