import React, {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cardWidthFor } from '../accessibility';
import { relativeDepthsFrom } from '../treeView';
import PersonCard from './PersonCard';

// A previous marriage with children needs room for those children to hang
// under their own heart instead of under the ex-partner's card.
const SPOUSE_LINK_WIDTH = 36;
const FORMER_LINK_WIDTH = 76;
const FORMER_LINK_CHILDREN_WIDTH = 152;
const CURRENT_LINK_CHILDREN_MAX = 112;
const MAX_ROUTING_LANES = 6;
const TREE_PADDING = 34;
// Small trees keep the pedigree-style ancestor layout. Larger trees switch to
// row packing so a childless sibling never reserves a descendant-sized block.
const COMPACT_LAYOUT_MIN_UNITS = 20;
const COMPACT_LAYOUT_PASSES = 6;
const DEFAULT_CARD_WIDTH = cardWidthFor();

export function pairKeyOf(firstId, secondId) {  const first = String(firstId);
  const second = String(secondId);
  return first < second ? `${first}\u0000${second}` : `${second}\u0000${first}`;
}

// The marriages that produced a person. Highlighting one of these while the
// child is hovered keeps the bright path continuous from the child up through
// the parents' heart and out to both parent cards.
export function parentPairKeys(families, personId) {
  const pairs = new Set();
  const id = String(personId == null ? '' : personId);
  if (!id) return pairs;
  (families || []).forEach((family) => {
    const isParent = (family.children || []).some(
      (childId) => String(childId) === id
    );
    if (!isParent) return;
    const husband = family.husband == null ? '' : String(family.husband);
    const wife = family.wife == null ? '' : String(family.wife);
    if (husband && wife) pairs.add(pairKeyOf(husband, wife));
  });
  return pairs;
}

// A child connector belongs to the two partners of one family and to the
// child that link points at. Nothing else in a multi-marriage unit is involved.
export function edgeInvolvesPerson(edge, personId) {
  const id = String(personId == null ? '' : personId);
  if (!id || !edge) return false;
  if (edge.childId != null && String(edge.childId) === id) return true;
  return (edge.parentIds || []).some((parentId) => String(parentId) === id);
}

// Siblings hang from the same parents' heart, so their connectors overlap for
// the first stretch. Painting the hovered person's lines last keeps them on
// top instead of being covered by a sibling's unhighlighted path.
export function orderEdgesForHighlight(edges, personId) {
  return (edges || [])
    .map((edge) => ({
      edge,
      highlighted: edgeInvolvesPerson(edge, personId),
    }))
    .sort((first, second) => Number(first.highlighted) - Number(second.highlighted));
}

// The marriage heart a hovered person's own parent line is anchored to. The
// connector is measured from that heart, so highlighting the same heart and
// its line keeps the bright path continuous out to both parents, even when the
// filtered family records no longer carry the pair.
export function parentHeartKeys(edges, personId) {
  const keys = new Set();
  const id = String(personId == null ? '' : personId);
  if (!id) return keys;
  (edges || []).forEach((edge) => {
    if (!edge || !edge.heartKey) return;
    if (edge.childId == null || String(edge.childId) !== id) return;
    keys.add(edge.heartKey);
  });
  return keys;
}

// A pointer hover is temporary and wins while it lasts; the clicked card is
// the persistent fallback. Both feed the exact same highlight pipeline.
export function resolveHighlightId(hoveredPersonId, selectedPersonId) {
  return hoveredPersonId || selectedPersonId || '';
}

// When the marriages in a group form a simple chain (A - B - C - D), return
// the people in chain order so every marriage sits between neighbours and
// its heart is drawn beside the card. Returns null for any other shape.
function pathOrderFor(ids, relationships) {
  if (ids.length < 3 || relationships.length !== ids.length - 1) return null;

  const adjacent = new Map(ids.map((id) => [id, []]));
  relationships.forEach((relationship) => {
    adjacent.get(relationship.firstId)?.push(relationship.secondId);
    adjacent.get(relationship.secondId)?.push(relationship.firstId);
  });

  if ([...adjacent.values()].some((links) => links.length > 2)) return null;

  const endpoints = ids.filter((id) => adjacent.get(id).length === 1);
  if (endpoints.length !== 2) return null;

  // Start from the endpoint whose only marriage is a former one, so the
  // ex-spouse is drawn on the left and the current partner on the right.
  const endpointStatus = (id) =>
    relationships.find(
      (relationship) => relationship.firstId === id || relationship.secondId === id
    )?.status;
  const start =
    endpointStatus(endpoints[1]) === 'former' && endpointStatus(endpoints[0]) !== 'former'
      ? endpoints[1]
      : endpoints[0];

  const walk = [start];
  while (walk.length < ids.length) {
    const current = walk[walk.length - 1];
    const before = walk[walk.length - 2];
    const next = (adjacent.get(current) || []).find(
      (candidate) => candidate !== before
    );
    if (!next || walk.includes(next)) return null;
    walk.push(next);
  }
  return walk;
}

// One icon for both marriage states so solid and broken hearts share the
// same size, outline and weight. Broken hearts get a crack and a white fill.
export function HeartIcon({ broken = false }) {
  return (
    <svg
      className={`heart-icon${broken ? ' is-broken' : ''}`}
      height="15"
      viewBox="0 0 24 24"
      width="15"
      aria-hidden="true"
    >
      <path
        d="M12 20.5s-7.8-4.7-9.6-9.4C1.2 7.9 3.2 4.8 6.4 4.8c2.1 0 3.7 1.2 4.6 2.8.9-1.6 2.5-2.8 4.6-2.8 3.2 0 5.2 3.1 4 6.3-1.8 4.7-9.6 9.4-9.6 9.4z"
        fill={broken ? '#fff' : 'currentColor'}
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.9"
      />
      {broken && (
        <path
          d="M12.6 7.4 10.6 11.6 13.4 12.8 11.2 17.4"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.6"
        />
      )}
    </svg>
  );
}

function yearFromDate(value) {
  const match = String(value == null ? '' : value).match(/\b(\d{4})\b/);
  return match ? Number(match[1]) : 0;
}

function cardCenterX(unit, memberIndex) {
  return unit.x - unit.width / 2 + unit.memberCenters[memberIndex];
}

function alignUnitMembers(unit, memberIds, targetX) {
  const memberIndexes = memberIds
    .map((personId) =>
      unit.members.findIndex((member) => String(member.id) === String(personId))
    )
    .filter((index) => index >= 0);

  if (!memberIndexes.length) return [];

  const currentCenter =
    memberIndexes.reduce(
      (sum, index) => sum + cardCenterX(unit, index),
      0
    ) / memberIndexes.length;

  unit.x += targetX - currentCenter;
  return memberIndexes.map((index) => cardCenterX(unit, index));
}

function packRow(units, row, pinned, gap) {
  if (!row || row.length < 2) return;
  const ordered = [...row].sort((first, second) => units[first].x - units[second].x);

  for (let index = 1; index < ordered.length; index += 1) {
    const previous = units[ordered[index - 1]];
    const current = units[ordered[index]];
    const minimumLeft = previous.x + previous.width / 2 + gap;
    const overlap = minimumLeft - (current.x - current.width / 2);
    if (overlap <= 0) continue;

    if (pinned.has(ordered[index]) && !pinned.has(ordered[index - 1])) {
      previous.x -= overlap;
      for (let back = index - 1; back > 0; back -= 1) {
        const before = units[ordered[back - 1]];
        const after = units[ordered[back]];
        const needed =
          before.x + before.width / 2 + gap - (after.x - after.width / 2);
        if (needed > 0) before.x -= needed;
      }
    } else {
      current.x += overlap;
    }
  }

  for (let index = ordered.length - 2; index >= 0; index -= 1) {
    const current = units[ordered[index]];
    const next = units[ordered[index + 1]];
    const maximumRight = next.x - next.width / 2 - gap;
    const overlap = current.x + current.width / 2 - maximumRight;
    if (overlap <= 0) continue;

    if (pinned.has(ordered[index]) && !pinned.has(ordered[index + 1])) {
      next.x += overlap;
    } else {
      current.x -= overlap;
    }
  }
}

// Pack a generation using the width of the cards that are actually visible.
// The minimum separation is folded into the offsets, leaving a simple
// nondecreasing fit which is solved with pool-adjacent-violators. Unlike the
// descendant blocks used by the pedigree layout, this never reserves space for
// children that were never added or are currently hidden.
function fitOrderedRowCenters(row, desired, widths, gapBetween) {
  if (!row.length) return [];

  const offsets = new Array(row.length);
  let cursor = TREE_PADDING;
  row.forEach((unitIndex, index) => {
    if (index > 0) {
      cursor +=
        widths[row[index - 1]] / 2 +
        gapBetween(index) +
        widths[unitIndex] / 2;
    }
    offsets[index] = cursor;
  });

  const blocks = [];
  desired.forEach((value, index) => {
    blocks.push({ count: 1, end: index, start: index, sum: value - offsets[index] });
    while (
      blocks.length > 1 &&
      blocks[blocks.length - 2].sum / blocks[blocks.length - 2].count >
        blocks[blocks.length - 1].sum / blocks[blocks.length - 1].count
    ) {
      const right = blocks.pop();
      const left = blocks.pop();
      blocks.push({
        count: left.count + right.count,
        end: right.end,
        start: left.start,
        sum: left.sum + right.sum,
      });
    }
  });

  const fitted = new Array(row.length);
  blocks.forEach((block) => {
    const value = block.sum / block.count;
    for (let index = block.start; index <= block.end; index += 1) {
      fitted[index] = offsets[index] + value;
    }
  });
  return fitted;
}

// Compact layout for large trees: every generation is packed against its real
// card widths, then children follow parents and parents follow children. Only
// existing visible units take part, so adding a child expands one local gap and
// removing that child closes it again.
function applyCompactRowLayout({
  componentOf,
  gap,
  componentGap,
  primaryChildrenByParent,
  rows,
  unitParents,
  unitWidths,
}) {
  const centers = new Map();

  rows.forEach((row) => {
    let cursor = TREE_PADDING;
    row.forEach((unitIndex, index) => {
      if (index > 0) {
        cursor += gap + unitWidths[unitIndex] / 2;
      }
      centers.set(unitIndex, cursor + unitWidths[unitIndex] / 2);
      cursor += unitWidths[unitIndex] / 2;
    });
  });

  const gapBetween = (row, index) =>
    index > 0 && componentOf[row[index - 1]] !== componentOf[row[index]]
      ? componentGap
      : gap;

  const meanCenter = (indexes) => {
    const values = indexes
      .map((unitIndex) => centers.get(unitIndex))
      .filter((value) => Number.isFinite(value));
    if (!values.length) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  };

  for (let pass = 0; pass < COMPACT_LAYOUT_PASSES; pass += 1) {
    // Children move towards the parents they are linked to.
    for (let depth = 1; depth < rows.length; depth += 1) {
      const row = rows[depth];
      const desired = row.map((unitIndex) => {
        const parentCenter = meanCenter(unitParents[unitIndex] || []);
        const current = centers.get(unitIndex);
        if (parentCenter == null || !Number.isFinite(current)) return current;
        return parentCenter * 0.85 + current * 0.15;
      });
      fitOrderedRowCenters(
        row,
        desired,
        unitWidths,
        (index) => gapBetween(row, index)
      ).forEach((center, index) => centers.set(row[index], center));
    }

    // Parents move towards the children that are actually visible.
    for (let depth = rows.length - 2; depth >= 0; depth -= 1) {
      const row = rows[depth];
      const desired = row.map((unitIndex) => {
        const childCenter = meanCenter(
          primaryChildrenByParent.get(unitIndex) || []
        );
        const current = centers.get(unitIndex);
        if (childCenter == null || !Number.isFinite(current)) return current;
        return childCenter * 0.85 + current * 0.15;
      });
      fitOrderedRowCenters(
        row,
        desired,
        unitWidths,
        (index) => gapBetween(row, index)
      ).forEach((center, index) => centers.set(row[index], center));
    }
  }

  const minLeft = Math.min(
    ...rows.flatMap((row) =>
      row.map((unitIndex) => centers.get(unitIndex) - unitWidths[unitIndex] / 2)
    )
  );
  const shift = Number.isFinite(minLeft) ? TREE_PADDING - minLeft : 0;
  centers.forEach((center, unitIndex) => {
    centers.set(unitIndex, center + shift);
  });
  return centers;
}

// Re-seat the home person's direct ancestry as a pedigree: the father side
// above-left, the mother side above-right, and each grandparent couple above
// the parent card it belongs to. Everything else keeps its existing order.
function applyHomePedigree({
  byId,
  depths,
  families,
  gap = 44,
  homePersonId,
  rows,
  units,
}) {
  const homeId = String(homePersonId || '');
  if (!homeId || !byId.has(homeId)) return;

  const personUnits = new Map();
  units.forEach((unit, unitIndex) => {
    unit.members.forEach((member) => {
      const id = String(member.id);
      if (!personUnits.has(id)) personUnits.set(id, []);
      personUnits.get(id).push(unitIndex);
    });
  });

  const homeUnits = personUnits.get(homeId) || [];
  if (!homeUnits.length) return;

  const homeUnitIndex = homeUnits[0];
  const homeMemberIndex = units[homeUnitIndex].members.findIndex(
    (member) => String(member.id) === homeId
  );
  if (homeMemberIndex < 0) return;

  const homeCenter = cardCenterX(units[homeUnitIndex], homeMemberIndex);
  if (!Number.isFinite(homeCenter)) return;

  units.forEach((unit) => {
    unit.x -= homeCenter;
  });

  const homeDepth = depths[homeUnitIndex] || 0;

  // Normalise the finished pedigree to its real bounds. The old layout padded
  // the shorter side so the home card sat in the middle of the canvas; the
  // viewport now centres on a card directly, so that mirrored empty space only
  // made distant relatives harder to reach.
  const normalizePedigreeScene = () => {
    const minLeft = units.reduce(
      (value, unit) => Math.min(value, unit.x - unit.width / 2),
      Number.POSITIVE_INFINITY
    );
    if (!Number.isFinite(minLeft)) return 0;

    const shift = TREE_PADDING - minLeft;
    units.forEach((unit) => {
      unit.x += shift;
    });

    const maxRight = units.reduce(
      (value, unit) => Math.max(value, unit.x + unit.width / 2),
      Number.NEGATIVE_INFINITY
    );
    return Number.isFinite(maxRight) ? maxRight + TREE_PADDING : 0;
  };

  if (homeDepth <= 0) {
    return normalizePedigreeScene();
  }

  const parentsCache = new Map();
  const parentIdsOf = (personId) => {
    const id = String(personId);
    if (parentsCache.has(id)) return parentsCache.get(id);

    const parentIds = new Set();
    const person = byId.get(id);
    if (person) {
      [person.parentId, person.secondParentId]
        .filter(Boolean)
        .forEach((parentId) => parentIds.add(String(parentId)));
    }

    (families || []).forEach((family) => {
      const isChild = (family.children || []).some(
        (childId) => String(childId) === id
      );
      if (!isChild) return;
      [family.husband, family.wife]
        .filter(Boolean)
        .forEach((parentId) => parentIds.add(String(parentId)));
    });

    const result = [...parentIds].filter((parentId) => byId.has(parentId));
    parentsCache.set(id, result);
    return result;
  };

  const ancestorUnitFor = (personId, depth) => {
    const ancestorIds = parentIdsOf(personId);
    if (!ancestorIds.length) return null;
    const candidates = [];
    ancestorIds.forEach((ancestorId) => {
      (personUnits.get(ancestorId) || []).forEach((unitIndex) => {
        if ((depths[unitIndex] || 0) !== depth) return;
        if (!candidates.includes(unitIndex)) candidates.push(unitIndex);
      });
    });
    if (!candidates.length) return null;

    return (
      candidates.find(
        (unitIndex) =>
          units[unitIndex].members.filter((member) =>
            ancestorIds.includes(String(member.id))
          ).length >= 2
      ) || candidates[0]
    );
  };

  const widenParentUnit = (unitIndex, parentIds, depth) => {
    if (parentIds.length < 2) return;
    const unit = units[unitIndex];
    const indexes = parentIds
      .map((personId) =>
        unit.members.findIndex(
          (member) => String(member.id) === String(personId)
        )
      )
      .filter((index) => index >= 0);
    if (indexes.length < 2) return;

    const [firstIndex, secondIndex] = indexes;
    if (Math.abs(firstIndex - secondIndex) !== 1) return;

    const firstAncestorUnit = ancestorUnitFor(parentIds[0], depth - 1);
    const secondAncestorUnit = ancestorUnitFor(parentIds[1], depth - 1);
    if (firstAncestorUnit == null || secondAncestorUnit == null) return;

    const required =
      (units[firstAncestorUnit].width + units[secondAncestorUnit].width) / 2 +
      44;
    const current = Math.abs(
      cardCenterX(unit, firstIndex) - cardCenterX(unit, secondIndex)
    );
    if (current >= required) return;

    const gapIndex = Math.min(firstIndex, secondIndex);
    const cardWidth = unit.cardWidth || DEFAULT_CARD_WIDTH;
    unit.linkWidths[gapIndex] =
      (unit.linkWidths[gapIndex] || 0) + (required - current);

    unit.width =
      unit.members.length * cardWidth +
      unit.linkWidths.reduce((sum, width) => sum + width, 0);

    let left = 0;
    unit.memberCenters = unit.members.map((_member, index) => {
      if (index > 0) {
        left += cardWidth + (unit.linkWidths[index - 1] || 0);
      }
      return left + cardWidth / 2;
    });
  };

  const pinned = new Set();
  const visited = new Set([homeId]);
  let level = [{ center: 0, id: homeId }];

  for (let depth = homeDepth - 1; depth >= 0 && level.length; depth -= 1) {
    const alignRequests = [];
    const nextIds = new Set();

    level.forEach(({ center, id }) => {
      const parentIds = parentIdsOf(id).filter(
        (parentId) => !visited.has(parentId)
      );
      if (!parentIds.length) return;

      const groups = new Map();
      parentIds.forEach((parentId) => {
        const candidates = (personUnits.get(parentId) || []).filter(
          (unitIndex) => (depths[unitIndex] || 0) === depth
        );
        if (!candidates.length) return;

        const shared = candidates.find((unitIndex) =>
          units[unitIndex].members.some(
            (member) =>
              String(member.id) !== String(parentId) &&
              parentIds.includes(String(member.id))
          )
        );
        const unitIndex = shared == null ? candidates[0] : shared;
        if (!groups.has(unitIndex)) groups.set(unitIndex, []);
        groups.get(unitIndex).push(parentId);
      });

      if (!groups.size) return;

      const ordered = [...groups.entries()].sort((first, second) => {
        const score = (ids) => {
          const genders = ids.map((parentId) => byId.get(parentId)?.gender);
          if (genders.includes('male')) return 0;
          if (genders.includes('female')) return 1;
          return 2;
        };
        return score(first[1]) - score(second[1]);
      });

      if (ordered.length === 1) {
        const [unitIndex, ids] = ordered[0];
        alignRequests.push({ ids, target: center, unitIndex });
        ids.forEach((parentId) => nextIds.add(parentId));
        return;
      }

      const offset = Math.max(
        160,
        (units[ordered[0][0]].width + units[ordered[1][0]].width) / 4 + 30
      );
      ordered.slice(0, 2).forEach(([unitIndex, ids], index) => {
        alignRequests.push({
          ids,
          target: center + (index === 0 ? -offset : offset),
          unitIndex,
        });
        ids.forEach((parentId) => nextIds.add(parentId));
      });
    });

    const requestsByUnit = new Map();
    alignRequests.forEach((request) => {
      if (!requestsByUnit.has(request.unitIndex)) {
        requestsByUnit.set(request.unitIndex, { ids: new Set(), targets: [] });
      }
      const entry = requestsByUnit.get(request.unitIndex);
      entry.targets.push(request.target);
      request.ids.forEach((personId) => entry.ids.add(personId));
    });

    requestsByUnit.forEach((entry, unitIndex) => {
      const ids = [...entry.ids];
      widenParentUnit(unitIndex, ids, depth);
      const target =
        entry.targets.reduce((sum, value) => sum + value, 0) /
        entry.targets.length;
      alignUnitMembers(units[unitIndex], ids, target);
      pinned.add(unitIndex);
    });

    packRow(units, rows[depth], pinned, gap);

    const nextLevel = [];
    nextIds.forEach((personId) => {
      const candidates = (personUnits.get(personId) || []).filter(
        (unitIndex) => (depths[unitIndex] || 0) === depth
      );
      if (!candidates.length) return;
      const unitIndex =
        candidates.find((candidate) => pinned.has(candidate)) || candidates[0];
      const unit = units[unitIndex];
      const memberIndex = unit.members.findIndex(
        (member) => String(member.id) === String(personId)
      );
      if (memberIndex < 0) return;
      nextLevel.push({
        center: cardCenterX(unit, memberIndex),
        id: personId,
      });
      visited.add(personId);
    });
    level = nextLevel;
  }

  return normalizePedigreeScene();
}

export function buildScene(
  people,
  families,
  showFormerSpouses = true,
  anchorPersonId = '',
  pedigreePersonId = '',
  cardWidth = DEFAULT_CARD_WIDTH
) {
  const byId = new Map(people.map((person) => [String(person.id), person]));
  const units = [];
  const personUnits = new Map(); // personId -> [unitIndex, ...]
  const familyUnitIndex = new Map(); // familyId -> unitIndex

  function addPersonToUnit(unitIndex, personId) {
    if (!personUnits.has(personId)) personUnits.set(personId, []);
    if (!personUnits.get(personId).includes(unitIndex)) {
      personUnits.get(personId).push(unitIndex);
    }
  }

  function relationshipInfoForLinkedParent(parentUnitIndex, linkedParentId) {
    const parentUnit = units[parentUnitIndex];
    const relationship = parentUnit?.relationships?.find(
      (entry) =>
        String(entry.firstId) === String(linkedParentId) ||
        String(entry.secondId) === String(linkedParentId)
    );
    if (relationship) return relationship;
    return {
      relationshipStatus: byId.get(String(linkedParentId))?.spouseStatus === 'former'
        ? 'former'
        : 'current',
    };
  }

  function linkChildToUnit(
    parentUnitIndex,
    childPersonId,
    linkedParentId,
    relationshipStatus = 'current',
    relationshipContext = null,
    participantIds = null
  ) {
    const childUnitIndexes = personUnits.get(String(childPersonId));
    if (!childUnitIndexes) return;

    // Only the partners of this one family are parents of this link. A unit
    // may hold a chain of several marriages, so using every unit member here
    // would light up a spouse's children from another marriage on hover.
    const parentIds = participantIds?.length
      ? participantIds.map(String)
      : linkedParentId
        ? [String(linkedParentId)]
        : [];

    childUnitIndexes.forEach((childUnitIndex) => {
      if (childUnitIndex === parentUnitIndex) return;
      if (!units[childUnitIndex].parentLinks) {
        units[childUnitIndex].parentLinks = new Map();
      }
      if (!units[childUnitIndex].parentLinks.has(parentUnitIndex)) {
        units[childUnitIndex].parentLinks.set(parentUnitIndex, {
          childId: String(childPersonId),
          parentId: linkedParentId ? String(linkedParentId) : null,
          parentIds,
          relationshipStatus,
          relationshipContext,
        });
      }
    });
  }

  // 1. Create units from families.
  // Families that share a spouse belong to one visual unit: the shared
  // person's card must not be duplicated when they have several spouses.
  const familyRecords = [];
  const memberSequence = [];
  const relationCountById = new Map();
  const relationshipByPair = new Map();
  const relationshipCountByPerson = new Map();

  function incrementRelationshipCount(personId) {
    const id = String(personId);
    relationshipCountByPerson.set(id, (relationshipCountByPerson.get(id) || 0) + 1);
  }

  const findRoot = (personId) => {
    let current = String(personId);
    if (!relationCountById.has(current)) relationCountById.set(current, current);

    let root = current;
    while (relationCountById.get(root) !== root) {
      root = relationCountById.get(root);
    }

    while (relationCountById.get(current) !== root) {
      const next = relationCountById.get(current);
      relationCountById.set(current, root);
      current = next;
    }
    return root;
  };

  const unionMembers = (firstId, secondId) => {
    const firstRoot = findRoot(firstId);
    const secondRoot = findRoot(secondId);
    if (firstRoot !== secondRoot) relationCountById.set(firstRoot, secondRoot);
    incrementRelationshipCount(secondId);
  };

  if (Array.isArray(families) && families.length) {
    families.forEach((family) => {
      const members = [];
      if (family.husband && byId.has(String(family.husband))) {
        members.push(byId.get(String(family.husband)));
      }
      if (family.wife && byId.has(String(family.wife))) {
        members.push(byId.get(String(family.wife)));
      }
      // Avoid duplicate if husband === wife
      const uniqueMembers = [];
      const seen = new Set();
      members.forEach((member) => {
        if (seen.has(String(member.id))) return;
        seen.add(String(member.id));
        uniqueMembers.push(member);
      });

      if (uniqueMembers.length === 0) return;

      const status = family.status || 'current';
      const isFormer =
        status === 'former' ||
        uniqueMembers.some((member) => member.spouseStatus === 'former');

      // Ex-spouses can be hidden through the user preferences.
      if (isFormer && !showFormerSpouses) return;

      familyRecords.push({
        family,
        members: uniqueMembers,
        status: isFormer ? 'former' : 'current',
        children: family.children || [],
      });

      uniqueMembers.forEach((member) => {
        const id = String(member.id);
        findRoot(id);
        if (!memberSequence.includes(id)) memberSequence.push(id);
      });

      if (uniqueMembers.length > 1) {
        const firstId = String(uniqueMembers[0].id);
        const secondId = String(uniqueMembers[1].id);
        unionMembers(firstId, secondId);
        incrementRelationshipCount(firstId);
        relationshipByPair.set(pairKeyOf(firstId, secondId), {
          familyId: family.id,
          firstId,
          secondId,
          status: isFormer ? 'former' : 'current',
          marriageDate: family.marriageDate || '',
          divorceDate: family.divorceDate || '',
        });
      }
    });
  }

  // A person can only have one current spouse. GEDCOM exports often list
  // several FAM records without divorce events; keep the newest marriage
  // current and treat the older ones as previous partnerships so their
  // broken-heart connections are shown.
  const recordIndex = new Map(
    familyRecords.map((record, index) => [record, index])
  );
  const newestCurrentByPerson = new Map();

  const isNewerCurrentMarriage = (candidate, current) => {
    const candidateYear = yearFromDate(candidate.family.marriageDate);
    const currentYear = yearFromDate(current.family.marriageDate);
    if (candidateYear !== currentYear) return candidateYear > currentYear;
    return recordIndex.get(candidate) > recordIndex.get(current);
  };

  familyRecords.forEach((record) => {
    if (record.status !== 'current') return;
    [record.family.husband, record.family.wife].forEach((personKey) => {
      if (!personKey) return;
      const id = String(personKey);
      const best = newestCurrentByPerson.get(id);
      if (!best || isNewerCurrentMarriage(record, best)) {
        newestCurrentByPerson.set(id, record);
      }
    });
  });

  familyRecords.forEach((record) => {
    if (record.status !== 'current') return;
    const husbandKey = record.family.husband
      ? String(record.family.husband)
      : null;
    const wifeKey = record.family.wife ? String(record.family.wife) : null;
    const newestForHusband =
      !husbandKey || newestCurrentByPerson.get(husbandKey) === record;
    const newestForWife =
      !wifeKey || newestCurrentByPerson.get(wifeKey) === record;
    if (newestForHusband && newestForWife) return;

    record.status = 'former';
    const relationship = relationshipByPair.get(
      pairKeyOf(husbandKey || '', wifeKey || '')
    );
    if (relationship) relationship.status = 'former';
  });

  const familyGroups = new Map();
  memberSequence.forEach((personId) => {
    const root = findRoot(personId);
    if (!familyGroups.has(root)) familyGroups.set(root, []);
    familyGroups.get(root).push(personId);
  });

  const familyGroupIndex = new Map();

  familyGroups.forEach((personIds) => {
    const relatedFamilyRecords = familyRecords.filter((record) =>
      record.members.some((member) => personIds.includes(String(member.id)))
    );
    // A marriage with only one partner in view has no relationship to draw.
    const relationships = relatedFamilyRecords
      .filter((record) => record.members.length > 1)
      .map((record) => {
      const firstId = String(record.members[0].id);
      const secondId = String(record.members[1].id);
      return {
        familyId: record.family.id,
        firstId,
        secondId,
        status: record.status,
        hasChildren: (record.children || []).length > 0,
        childCount: (record.children || []).length,
        marriageDate: record.family.marriageDate || '',
        divorceDate: record.family.divorceDate || '',
      };
    });

    // Put the most-connected person between all spouses so no card is
    // repeated: one spouse goes to the left and the rest to the right.
    const anchorPersonId = personIds.reduce((bestId, personId) => {
      const bestCount = relationshipCountByPerson.get(bestId) || 0;
      const currentCount = relationshipCountByPerson.get(personId) || 0;
      return currentCount > bestCount ? personId : bestId;
    }, personIds[0]);
    const anchorSpouseIds = relationships.reduce((spouseIds, relationship) => {
      const otherId =
        relationship.firstId === anchorPersonId
          ? relationship.secondId
          : relationship.secondId === anchorPersonId
            ? relationship.firstId
            : null;
      if (otherId && !spouseIds.includes(otherId)) spouseIds.push(otherId);
      return spouseIds;
    }, []);
    const otherPersonIds = personIds.filter(
      (personId) => personId !== anchorPersonId && !anchorSpouseIds.includes(personId)
    );
    const statusWithAnchor = (partnerId) => {
      const relationship = relationships.find(
        (entry) =>
          (entry.firstId === anchorPersonId && entry.secondId === partnerId) ||
          (entry.secondId === anchorPersonId && entry.firstId === partnerId)
      );
      return relationship ? relationship.status : 'current';
    };
    const formerAnchorIds = anchorSpouseIds.filter(
      (partnerId) => statusWithAnchor(partnerId) === 'former'
    );
    const currentAnchorIds = anchorSpouseIds.filter(
      (partnerId) => statusWithAnchor(partnerId) !== 'former'
    );
    // Former partners sit on the left, the current partner on the right.
    const chainOrder = pathOrderFor(personIds, relationships);
    const orderedPersonIds =
      chainOrder ||
      (personIds.length > 2
        ? [
            ...formerAnchorIds,
            anchorPersonId,
            ...currentAnchorIds,
            ...otherPersonIds,
          ]
        : personIds);
    const members = orderedPersonIds
      .map((personId) => byId.get(personId))
      .filter(Boolean);

    const children = [...new Set(relatedFamilyRecords.flatMap((record) => record.children))];
    const unitIndex = units.length;
    const unitId = `family-group-${orderedPersonIds.join('-')}`;

    relatedFamilyRecords.forEach((record) => {
      familyUnitIndex.set(String(record.family.id), unitIndex);
      familyGroupIndex.set(String(record.family.id), personIds[0]);
    });

    units.push({
      id: unitId,
      members,
      formerMemberIds: new Set(
        members
          .filter((member) => {
            const links = relationships.filter(
              (relationship) =>
                String(relationship.firstId) === String(member.id) ||
                String(relationship.secondId) === String(member.id)
            );
            return (
              links.length > 0 &&
              links.every((relationship) => relationship.status === 'former')
            );
          })
          .map((member) => String(member.id))
      ),
      familyIds: relatedFamilyRecords.map((record) => record.family.id),
      familyId: relatedFamilyRecords[0]?.family.id || null,
      relationships,
      relationshipByPair: new Map(
        relationships.map((relationship) => [
          pairKeyOf(relationship.firstId, relationship.secondId),
          relationship,
        ])
      ),
      status: relatedFamilyRecords.some((record) => record.status === 'current')
        ? 'current'
        : 'former',
      marriageDate: relatedFamilyRecords[0]?.family.marriageDate || '',
      divorceDate: relatedFamilyRecords[0]?.family.divorceDate || '',
      children,
    });
    personIds.forEach((personId) => addPersonToUnit(unitIndex, personId));
  });

  // 2. Legacy spouseId-based units for people not in any family
  const peopleInFamilies = new Set();
  if (Array.isArray(families) && families.length) {
    families.forEach((f) => {
      if (f.husband) peopleInFamilies.add(String(f.husband));
      if (f.wife) peopleInFamilies.add(String(f.wife));
    });
  }

  people.forEach((person) => {
    const pid = String(person.id);
    if (personUnits.has(pid)) return; // already in a family unit
    if (peopleInFamilies.has(pid)) return; // covered

    // Legacy: if has spouseId, create couple unit
    if (person.spouseId && byId.has(String(person.spouseId))) {
      const spouse = byId.get(String(person.spouseId));
      if (String(spouse.spouseId || '') === pid) {
        // mutual — create unit if spouse not already in a unit with this person
        const alreadyPaired = units.some(
          (u) =>
            u.members.some((m) => String(m.id) === pid) &&
            u.members.some((m) => String(m.id) === String(spouse.id))
        );
        const spouseAlreadyPlaced = (personUnits.get(String(spouse.id)) || []).length > 0;
        const status =
          person.spouseStatus === 'former' || spouse.spouseStatus === 'former'
            ? 'former'
            : 'current';
        if (
          !alreadyPaired &&
          !spouseAlreadyPlaced &&
          (status !== 'former' || showFormerSpouses)
        ) {
          const relationship = {
            familyId: null,
            firstId: pid,
            secondId: String(spouse.id),
            status,
            marriageDate: '',
            divorceDate: '',
          };
          const unitIndex = units.length;
          units.push({
            id: `legacy-${pid}`,
            members: [person, spouse],
            familyId: null,
            familyIds: [],
            relationships: [relationship],
            relationshipByPair: new Map([
              [pairKeyOf(pid, String(spouse.id)), relationship],
            ]),
            status,
            marriageDate: '',
            divorceDate: '',
            children: [],
          });
          addPersonToUnit(unitIndex, pid);
          addPersonToUnit(unitIndex, String(spouse.id));
          return;
        }

        if (alreadyPaired) return;

        if (!spouseAlreadyPlaced) return;
      }
    }

    // Single-person unit
    const unitIndex = units.length;
    units.push({
      id: `single-${pid}`,
      members: [person],
      familyId: null,
      status: 'current',
      marriageDate: '',
      divorceDate: '',
      children: [],
    });
    addPersonToUnit(unitIndex, pid);
  });

  // 3. Attach children to parent units
  // For each family, its children's units get this family's unit as parent
  if (Array.isArray(families) && families.length) {
    families.forEach((family) => {
      const parentUnitIndex = familyUnitIndex.get(String(family.id));
      if (parentUnitIndex == null) return;
      (family.children || []).forEach((childId) => {
        const childUnits = personUnits.get(String(childId));
        if (!childUnits) return;

        const childPerson = byId.get(String(childId));
        const parentCandidates = [family.husband, family.wife]
          .filter(Boolean)
          .map(String);
        const linkedParentId =
          parentCandidates.find(
            (parentId) => byId.get(parentId)?.gender === childPerson?.gender
          ) || parentCandidates[0] || null;
        const familyRelationship =
          family.husband && family.wife
            ? relationshipByPair.get(pairKeyOf(family.husband, family.wife))
            : null;
        const participantIds = [family.husband, family.wife]
          .filter(Boolean)
          .map(String);
        const relationshipStatus =
          familyRelationship?.status ||
          ((family.status === 'former' ||
            parentCandidates.some((parentId) => byId.get(parentId)?.spouseStatus === 'former'))
            ? 'former'
            : 'current');

        childUnits.forEach((cu) => {
          if (!units[cu].parentUnits) units[cu].parentUnits = new Set();
          units[cu].parentUnits.add(parentUnitIndex);
          linkChildToUnit(
            parentUnitIndex,
            childId,
            linkedParentId,
            relationshipStatus,
            familyRelationship,
            participantIds
          );
        });
      });
    });
  }

  // Legacy: children linked via parentId
  people.forEach((person) => {
    if (!person.parentId) return;
    const parentPerson = byId.get(String(person.parentId));
    if (!parentPerson) return;
    const parentUnits = personUnits.get(String(person.parentId));
    if (!parentUnits) return;
    const childUnits = personUnits.get(String(person.id));
    if (!childUnits) return;
    parentUnits.forEach((pu) => {
      childUnits.forEach((cu) => {
        if (pu === cu) return;
        if (!units[cu].parentUnits) units[cu].parentUnits = new Set();
        units[cu].parentUnits.add(pu);
        const relationshipInfo = relationshipInfoForLinkedParent(
          pu,
          person.parentId
        );
        linkChildToUnit(
          pu,
          person.id,
          person.parentId,
          relationshipInfo.relationshipStatus,
          relationshipInfo
        );
      });
    });
  });

  // 4. Handle secondParentId (legacy)
  people.forEach((person) => {
    if (!person.secondParentId) return;
    const parentUnits = personUnits.get(String(person.secondParentId));
    if (!parentUnits) return;
    const childUnits = personUnits.get(String(person.id));
    if (!childUnits) return;
    parentUnits.forEach((pu) => {
      childUnits.forEach((cu) => {
        if (pu === cu) return;
        if (!units[cu].parentUnits) units[cu].parentUnits = new Set();
        units[cu].parentUnits.add(pu);
        const relationshipInfo = relationshipInfoForLinkedParent(
          pu,
          person.secondParentId
        );
        linkChildToUnit(
          pu,
          person.id,
          person.secondParentId,
          relationshipInfo.relationshipStatus,
          relationshipInfo
        );
      });
    });
  });


  // Place the descendant in a two-card spouse pair at the same side as the
  // linked parent where possible. Longer marriage chains must keep their
  // chain order, otherwise an ex-partner can end up between a couple and the
  // children of the current marriage appear attached to the ex.
  units.forEach((childUnit) => {
    if (!childUnit.parentUnits?.size || childUnit.members.length !== 2) return;

    const parentUnitIndex = [...childUnit.parentUnits][0];
    const parentUnit = units[parentUnitIndex];
    const parentLink = childUnit.parentLinks?.get(parentUnitIndex);
    if (!parentUnit || !parentLink?.childId) return;

    const childPosition = childUnit.members.findIndex(
      (member) => String(member.id) === parentLink.childId
    );
    if (childPosition < 0) return;

    const parentPosition = parentUnit.members.findIndex(
      (member) => String(member.id) === parentLink.parentId
    );
    const targetPosition = Math.min(
      parentPosition >= 0 ? parentPosition : 0,
      childUnit.members.length - 1
    );
    if (targetPosition === childPosition) return;

    const reorderedMembers = [...childUnit.members];
    const [childMember] = reorderedMembers.splice(childPosition, 1);
    reorderedMembers.splice(targetPosition, 0, childMember);
    childUnit.members = reorderedMembers;
  });

  // Spouse / ex-spouse links keep a card without parent cards in the
  // generation of its spouse.
  const unitPartners = units.map(() => new Set());

  people.forEach((person) => {
    const pid = String(person.id);
    const spouseId = person.spouseId ? String(person.spouseId) : null;
    if (!spouseId) return;

    const spouse = byId.get(spouseId);
    if (!spouse) return;

    const ownUnits = personUnits.get(pid) || [];
    const partnerUnits = personUnits.get(String(spouse.id)) || [];
    partnerUnits.forEach((partnerUnitIndex) => {
      ownUnits.forEach((ownUnitIndex) => {
        // Couple members sharing one unit are already in the same generation.
        if (ownUnitIndex === partnerUnitIndex) return;
        unitPartners[ownUnitIndex].add(partnerUnitIndex);
      });
    });
  });

  // 5. Compute depths. Generations are strictly parent-based so every child
  // sits exactly one row below its parents. A spouse's depth is only used
  // for people who have no recorded parents.
  const unitParents = units.map((u) => [...(u.parentUnits || [])]);
  const depths = new Array(units.length).fill(0);
  const resolved = new Array(units.length).fill(false);
  const visiting = new Set();

  function resolveParentDepth(unitIndex) {
    if (resolved[unitIndex]) return depths[unitIndex];
    if (visiting.has(unitIndex)) return 0;
    visiting.add(unitIndex);
    let depth = 0;
    for (const parentIndex of unitParents[unitIndex]) {
      depth = Math.max(depth, resolveParentDepth(parentIndex) + 1);
    }
    visiting.delete(unitIndex);
    resolved[unitIndex] = true;
    depths[unitIndex] = depth;
    return depth;
  }

  units.forEach((_unit, unitIndex) => resolveParentDepth(unitIndex));

  // Units without parents follow the deepest partner so a spouse is never
  // placed above the family they married into.
  let partnerChanged = true;
  let partnerPasses = 0;

  while (partnerChanged && partnerPasses <= units.length) {
    partnerChanged = false;
    partnerPasses += 1;

    for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
      if (unitParents[unitIndex].length) continue;
      for (const partnerIndex of unitPartners[unitIndex]) {
        if (depths[partnerIndex] > depths[unitIndex]) {
          depths[unitIndex] = depths[partnerIndex];
          partnerChanged = true;
        }
      }
    }
  }

  // Anchor the whole connected family to the selected (or home) person so
  // grandparents on both sides share a row even when only one side has
  // recorded great-grandparents. Units that are not connected to the anchor
  // keep their own root-based depths.
  const anchorId = String(anchorPersonId || '');
  if (anchorId && byId.has(anchorId)) {
    const relativeDepths = relativeDepthsFrom(people, families, anchorId);
    const unitDepths = new Map();

    units.forEach((unit, unitIndex) => {
      let depth = null;
      unit.members.forEach((member) => {
        const memberDepth = relativeDepths.get(String(member.id));
        if (memberDepth == null) return;
        if (depth == null || memberDepth > depth) depth = memberDepth;
      });
      if (depth != null) unitDepths.set(unitIndex, depth);
    });

    if (unitDepths.size) {
      const topDepth = Math.min(...unitDepths.values());
      unitDepths.forEach((depth, unitIndex) => {
        depths[unitIndex] = depth - topDepth;
      });
    }
  }

  // 6. Build rows
  const maxDepth = depths.reduce((m, d) => Math.max(m, d), 0);
  const rows = Array.from({ length: maxDepth + 1 }, () => []);
  units.forEach((_u, i) => rows[depths[i]].push(i));

  // 7. Sort rows
  const labelOf = (unitIndex) =>
    units[unitIndex].members
      .map((m) => `${m.firstName} ${m.lastName}`.trim())
      .join(' & ');

  const orderInRow = new Map();
  rows.forEach((row) => {
    const avgParentOrder = (unitIndex) => {
      const orders = unitParents[unitIndex]
        .map((p) => orderInRow.get(p))
        .filter((o) => o != null);
      if (!orders.length) return Number.POSITIVE_INFINITY;
      return orders.reduce((t, o) => t + o, 0) / orders.length;
    };
    row.sort((a, b) => {
      const ao = avgParentOrder(a);
      const bo = avgParentOrder(b);
      if (ao !== bo) {
        if (ao === Number.POSITIVE_INFINITY) return 1;
        if (bo === Number.POSITIVE_INFINITY) return -1;
        return ao - bo;
      }
      return labelOf(a).localeCompare(labelOf(b));
    });
    row.forEach((ui, order) => orderInRow.set(ui, order));
  });

  // 8. Remove crossings with adjacent swaps. Only swaps that strictly reduce
  // the number of crossing links are kept, so this pass is deterministic and
  // cannot make a row worse.
  const gapEdges = () => {
    const gaps = new Map();
    units.forEach((unit, childIndex) => {
      (unitParents[childIndex] || []).forEach((parentIndex) => {
        const key = `${depths[parentIndex]}-${depths[childIndex]}`;
        if (!gaps.has(key)) gaps.set(key, []);
        gaps.get(key).push({
          parent: orderInRow.get(parentIndex),
          child: orderInRow.get(childIndex),
        });
      });
    });
    return gaps;
  };

  const countCrossings = (gaps) => {
    let total = 0;
    gaps.forEach((edges) => {
      for (let first = 0; first < edges.length; first += 1) {
        for (let second = first + 1; second < edges.length; second += 1) {
          if (
            (edges[first].parent - edges[second].parent) *
              (edges[first].child - edges[second].child) <
            0
          ) {
            total += 1;
          }
        }
      }
    });
    return total;
  };

  let currentCrossings = countCrossings(gapEdges());

  for (let pass = 0; pass < 4 && currentCrossings > 0; pass += 1) {
    let improved = false;

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];

      for (let index = 0; index < row.length - 1; index += 1) {
        const first = row[index];
        const second = row[index + 1];

        row[index] = second;
        row[index + 1] = first;
        orderInRow.set(first, index + 1);
        orderInRow.set(second, index);

        const nextCrossings = countCrossings(gapEdges());
        if (nextCrossings < currentCrossings) {
          currentCrossings = nextCrossings;
          improved = true;
        } else {
          row[index] = first;
          row[index + 1] = second;
          orderInRow.set(first, index);
          orderInRow.set(second, index + 1);
        }
      }
    }

    if (!improved) break;
  }

  // Layout: small trees reserve descendant blocks bottom-up so each parent is
  // centred over its family. Large trees switch to row packing; otherwise a
  // childless sibling is pushed outward by a distant cousin's descendants.
  const compactLayout = units.length >= COMPACT_LAYOUT_MIN_UNITS;
  const CARD_WIDTH = cardWidth;
  const BASE_UNIT_GAP = 44;
  const ROUTING_UNIT_GAP = 76;
  const COMPONENT_GAP = 140;

  // Links that skip a generation need a free vertical column between card
  // groups, so leave more room between units when the scene has any.
  const hasSkippingEdges = units.some((unit, childIndex) =>
    [...(unit.parentUnits || [])].some(
      (parentIndex) => (depths[childIndex] || 0) - (depths[parentIndex] || 0) > 1
    )
  );
  const UNIT_GAP = hasSkippingEdges ? ROUTING_UNIT_GAP : BASE_UNIT_GAP;

  // Where the heart for a marriage is drawn: in the gap between the partners
  // when they are neighbours, otherwise in the gap beside the partner with
  // fewer marriages (the ex-partner rather than the shared hub). The marriage
  // line then runs behind the cards in between.
  function heartGapIndex(unitIndex, relationship) {
    const unit = units[unitIndex];
    if (!unit?.heartGapByPair) return null;
    const gapIndex = unit.heartGapByPair.get(
      pairKeyOf(relationship.firstId, relationship.secondId)
    );
    return gapIndex == null ? null : gapIndex;
  }

  units.forEach((unit) => {
    const relationships = unit.relationships || [];
    const degree = new Map();
    relationships.forEach((relationship) => {
      [relationship.firstId, relationship.secondId].forEach((personId) => {
        const id = String(personId);
        degree.set(id, (degree.get(id) || 0) + 1);
      });
    });

    const indexOfMember = (personId) =>
      unit.members.findIndex((member) => String(member.id) === String(personId));
    const gapKey = (relationship) =>
      pairKeyOf(relationship.firstId, relationship.secondId);

    unit.heartGapByPair = new Map();
    const occupied = new Set();

    // Neighbouring partners always keep the heart in their own gap.
    relationships.forEach((relationship) => {
      const firstIndex = indexOfMember(relationship.firstId);
      const secondIndex = indexOfMember(relationship.secondId);
      if (firstIndex < 0 || secondIndex < 0) return;
      if (Math.abs(firstIndex - secondIndex) !== 1) return;
      const gapIndex = Math.min(firstIndex, secondIndex);
      unit.heartGapByPair.set(gapKey(relationship), gapIndex);
      occupied.add(gapIndex);
    });

    // Marriages drawn behind the cards get the gap beside the partner with
    // fewer marriages (the ex rather than the shared hub). If that gap already
    // holds a heart, take the nearest free gap so two hearts never overlap.
    relationships
      .filter((relationship) => {
        const firstIndex = indexOfMember(relationship.firstId);
        const secondIndex = indexOfMember(relationship.secondId);
        return (
          firstIndex >= 0 &&
          secondIndex >= 0 &&
          Math.abs(firstIndex - secondIndex) !== 1
        );
      })
      .sort(
        (first, second) =>
          Number(Boolean(second.hasChildren)) -
          Number(Boolean(first.hasChildren))
      )
      .forEach((relationship) => {
        const firstIndex = indexOfMember(relationship.firstId);
        const secondIndex = indexOfMember(relationship.secondId);
        const firstIsLeaf =
          (degree.get(String(relationship.firstId)) || 0) <=
          (degree.get(String(relationship.secondId)) || 0);
        const leafIndex = firstIsLeaf ? firstIndex : secondIndex;
        const preferred =
          leafIndex + 1 < unit.members.length
            ? leafIndex
            : Math.max(0, leafIndex - 1);
        const lastGap = unit.members.length - 2;

        let gapIndex = preferred;
        if (occupied.has(gapIndex)) {
          let found = null;
          for (let distance = 1; distance <= lastGap + 1 && found == null; distance += 1) {
            const candidates = [preferred - distance, preferred + distance];
            for (let index = 0; index < candidates.length; index += 1) {
              const candidate = candidates[index];
              if (candidate < 0 || candidate > lastGap) continue;
              if (occupied.has(candidate)) continue;
              found = candidate;
              break;
            }
          }
          if (found != null) gapIndex = found;
        }

        unit.heartGapByPair.set(gapKey(relationship), gapIndex);
        occupied.add(gapIndex);
      });
  });

  // The gap widths follow the hearts: a previous marriage with children gets
  // a wide gap so those children hang under their own heart instead of under
  // an unrelated card. Marriages drawn behind the cards need the room too.
  // A marriage with several children also gets a wider gap so their drop
  // lines can fan out under the heart instead of stacking on one column.
  const gapWidthFor = (relationship, behind) => {
    const childCount = relationship.childCount || 0;

    if (behind || relationship.status === 'former') {
      return childCount ? FORMER_LINK_CHILDREN_WIDTH : FORMER_LINK_WIDTH;
    }

    if (!childCount) return SPOUSE_LINK_WIDTH;

    return Math.min(
      CURRENT_LINK_CHILDREN_MAX,
      SPOUSE_LINK_WIDTH + childCount * 28
    );
  };

  units.forEach((unit, unitIndex) => {
    const gapWidths = unit.members.slice(1).map(() => 0);
    (unit.relationships || []).forEach((relationship) => {
      const gapIndex = heartGapIndex(unitIndex, relationship);
      if (gapIndex == null) return;
      const firstIndex = unit.members.findIndex(
        (member) => String(member.id) === String(relationship.firstId)
      );
      const secondIndex = unit.members.findIndex(
        (member) => String(member.id) === String(relationship.secondId)
      );
      const behind = Math.abs(firstIndex - secondIndex) !== 1;
      gapWidths[gapIndex] = Math.max(
        gapWidths[gapIndex],
        gapWidthFor(relationship, behind)
      );
    });
    unit.linkWidths = gapWidths.map((width) => width || SPOUSE_LINK_WIDTH);
  });

  const unitWidths = units.map(
    (unit) =>
      unit.members.length * CARD_WIDTH +
      unit.linkWidths.reduce((sum, width) => sum + width, 0)
  );

  function memberCenterOffset(unitIndex, memberIndex) {
    const width = unitWidths[unitIndex];
    const linkWidths = units[unitIndex].linkWidths;
    let left = 0;
    for (let index = 0; index < memberIndex; index += 1) {
      left += CARD_WIDTH + (linkWidths[index] || 0);
    }
    return left + CARD_WIDTH / 2 - width / 2;
  }

  // Children are laid out under the heart of their own marriage, including
  // marriages whose heart sits in the gap beside an ex-partner.
  function marriageAnchorOffset(unitIndex, relationship) {
    const gapIndex = heartGapIndex(unitIndex, relationship);
    if (gapIndex == null) return 0;
    return (
      (memberCenterOffset(unitIndex, gapIndex) +
        memberCenterOffset(unitIndex, gapIndex + 1)) /
      2
    );
  }

  const primaryParentOf = new Map();

  units.forEach((unit, unitIndex) => {
    const parents = [...(unit.parentUnits || [])].sort(
      (first, second) =>
        depths[second] - depths[first] ||
        orderInRow.get(first) - orderInRow.get(second) ||
        first - second
    );
    if (parents.length) primaryParentOf.set(unitIndex, parents[0]);
  });

  const primaryChildrenByParent = new Map();
  primaryParentOf.forEach((parentIndex, childIndex) => {
    if (depths[childIndex] <= depths[parentIndex]) return;
    if (!primaryChildrenByParent.has(parentIndex)) primaryChildrenByParent.set(parentIndex, []);
    primaryChildrenByParent.get(parentIndex).push(childIndex);
  });

  // Children are ordered by the marriage that produced them (left to right
  // by partner order), then by name so siblings stay together.
  primaryChildrenByParent.forEach((children, parentIndex) => {
    const groupOffset = (childIndex) => {
      const context = units[childIndex].parentLinks?.get(parentIndex)?.relationshipContext;
      if (!context?.firstId || !context?.secondId) return 0;
      return marriageAnchorOffset(parentIndex, context);
    };
    children.sort(
      (first, second) =>
        groupOffset(first) - groupOffset(second) ||
        orderInRow.get(first) - orderInRow.get(second) ||
        labelOf(first).localeCompare(labelOf(second))
    );
  });

  // Connected components keep one family's rows contiguous, so unrelated
  // families never interleave and produce long cross-tree lines.
  const componentOf = new Array(units.length).fill(-1);
  let componentCursor = 0;

  for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
    if (componentOf[unitIndex] >= 0) continue;
    const componentId = componentCursor;
    const queue = [unitIndex];
    componentOf[unitIndex] = componentId;
    while (queue.length) {
      const current = queue.shift();
      const neighbours = [
        ...(unitParents[current] || []),
        ...(primaryChildrenByParent.get(current) || []),
      ];
      neighbours.forEach((neighbourIndex) => {
        if (componentOf[neighbourIndex] >= 0) return;
        componentOf[neighbourIndex] = componentId;
        queue.push(neighbourIndex);
      });
    }
    componentCursor += 1;
  }

  const layoutX = new Map();
  let layoutCursor = 0;

  // Every child is placed under the heart of the marriage that produced it,
  // and only moves sideways when it would collide with a sibling. The space a
  // subtree reserves is the union of the parent unit and those heart anchors,
  // so a single child sits exactly on its parents' connection.
  const subtreeMetrics = new Map();

  function childAnchorOffset(parentIndex, childIndex) {
    const context = units[childIndex].parentLinks?.get(parentIndex)
      ?.relationshipContext;
    if (!context?.firstId || !context?.secondId) return 0;
    return marriageAnchorOffset(parentIndex, context);
  }

  function resolveChildCenters(parentIndex) {
    const children = primaryChildrenByParent.get(parentIndex) || [];
    if (!children.length) return [];

    const desired = children.map((childIndex) =>
      childAnchorOffset(parentIndex, childIndex)
    );
    const metrics = children.map((childIndex) => subtreeMetricsOf(childIndex));
    const centers = desired.slice();

    // Forward pass: keep siblings apart while preserving their heart order.
    for (let index = 1; index < children.length; index += 1) {
      const minCenter =
        centers[index - 1] +
        metrics[index - 1].right -
        metrics[index].left +
        UNIT_GAP;
      if (centers[index] < minCenter) centers[index] = minCenter;
    }

    // Shift the resolved group back towards the hearts so the parent stays
    // visually centred instead of drifting to the right.
    const desiredMean =
      desired.reduce((sum, value) => sum + value, 0) / desired.length;
    const resolvedMean =
      centers.reduce((sum, value) => sum + value, 0) / centers.length;
    const shift = desiredMean - resolvedMean;
    if (Math.abs(shift) > 0.5) {
      for (let index = 0; index < centers.length; index += 1) {
        centers[index] += shift;
      }
    }

    return centers;
  }

  function subtreeMetricsOf(unitIndex) {
    if (subtreeMetrics.has(unitIndex)) return subtreeMetrics.get(unitIndex);

    const unitHalf = unitWidths[unitIndex] / 2;
    let left = -unitHalf;
    let right = unitHalf;

    const children = primaryChildrenByParent.get(unitIndex) || [];
    const centers = resolveChildCenters(unitIndex);

    children.forEach((childIndex, index) => {
      const childMetrics = subtreeMetricsOf(childIndex);
      left = Math.min(left, centers[index] + childMetrics.left);
      right = Math.max(right, centers[index] + childMetrics.right);
    });

    const metrics = { left, right, width: right - left };
    subtreeMetrics.set(unitIndex, metrics);
    return metrics;
  }

  function placeUnit(unitIndex, centerX, seen = new Set()) {
    if (layoutX.has(unitIndex) || seen.has(unitIndex)) return;
    seen.add(unitIndex);
    layoutX.set(unitIndex, centerX);

    const children = primaryChildrenByParent.get(unitIndex) || [];
    if (!children.length) return;

    const centers = resolveChildCenters(unitIndex);
    children.forEach((childIndex, index) => {
      placeUnit(childIndex, centerX + centers[index], seen);
    });
  }

  // Roots are laid out component by component so unrelated families never
  // interleave inside a generation row.
  const rootUnits = units
    .map((_unit, unitIndex) => unitIndex)
    .filter((unitIndex) => !primaryParentOf.has(unitIndex));

  rootUnits.sort((first, second) => labelOf(first).localeCompare(labelOf(second)));

  const componentOrder = [
    ...new Set(rootUnits.map((unitIndex) => componentOf[unitIndex])),
  ];
  componentOrder.sort((first, second) => {
    const firstRoot = rootUnits.find(
      (unitIndex) => componentOf[unitIndex] === first
    );
    const secondRoot = rootUnits.find(
      (unitIndex) => componentOf[unitIndex] === second
    );
    return labelOf(firstRoot).localeCompare(labelOf(secondRoot));
  });

  componentOrder.forEach((componentIndex, index) => {
    if (index > 0) layoutCursor += COMPONENT_GAP;
    rootUnits
      .filter((unitIndex) => componentOf[unitIndex] === componentIndex)
      .forEach((unitIndex) => {
        if (layoutX.has(unitIndex)) return;
        const metrics = subtreeMetricsOf(unitIndex);
        placeUnit(unitIndex, layoutCursor - metrics.left);
        layoutCursor += metrics.width + UNIT_GAP;
      });
  });

  // Normalize the finished layout so the leftmost card starts just inside
  // the tree padding instead of leaving a large empty strip on the left.
  const minLeft = units.reduce(
    (value, _unit, unitIndex) =>
      Math.min(value, (layoutX.get(unitIndex) || 0) - unitWidths[unitIndex] / 2),
    Number.POSITIVE_INFINITY
  );

  if (Number.isFinite(minLeft)) {
    units.forEach((_unit, unitIndex) => {
      layoutX.set(
        unitIndex,
        (layoutX.get(unitIndex) || 0) - minLeft + TREE_PADDING
      );
    });
  }

  units.forEach((unit, unitIndex) => {
    unit.x = layoutX.get(unitIndex) || 0;
    unit.width = unitWidths[unitIndex];
    unit.cardWidth = CARD_WIDTH;
    unit.layoutCenter = unit.x;
    unit.memberCenters = unit.members.map(
      (_member, memberIndex) =>
        memberCenterOffset(unitIndex, memberIndex) + unit.width / 2
    );
  });

  let pedigreeWidth = 0;
  if (compactLayout) {
    const compactCenters = applyCompactRowLayout({
      componentOf,
      gap: UNIT_GAP,
      componentGap: COMPONENT_GAP,
      primaryChildrenByParent,
      rows,
      unitParents,
      unitWidths,
    });
    compactCenters.forEach((center, unitIndex) => {
      units[unitIndex].x = center;
      units[unitIndex].layoutCenter = center;
    });

    // Keep the width benefits of row packing, but seat the focused person's
    // direct ancestry above them. Only the ancestor rows are re-packed, so
    // collateral branches keep their compact positions apart from the local
    // shifts needed to avoid overlaps.
    if (pedigreePersonId) {
      pedigreeWidth =
        applyHomePedigree({
          byId,
          depths,
          families,
          gap: UNIT_GAP,
          homePersonId: pedigreePersonId,
          rows,
          units,
        }) || 0;
      units.forEach((unit) => {
        unit.layoutCenter = unit.x;
      });
    }
  } else if (pedigreePersonId) {
    pedigreeWidth =
      applyHomePedigree({
        byId,
        depths,
        families,
        homePersonId: pedigreePersonId,
        rows,
        units,
      }) || 0;
    units.forEach((unit) => {
      unit.layoutCenter = unit.x;
    });
  }

  rows.forEach((row) => {
    row.sort((first, second) => units[first].x - units[second].x);
  });

  const contentWidth = Math.max(
    68,
    ...units.map((unit) => unit.x + unit.width / 2)
  ) + 68;
  const layoutWidth = Math.max(contentWidth, pedigreeWidth);

  // One-based row for each person as actually drawn, so the details row and
  // same-name pickers can show the same generation number as the canvas.
  const rowByPersonId = new Map();
  units.forEach((unit, unitIndex) => {
    unit.members.forEach((member) => {
      const id = String(member.id);
      const row = depths[unitIndex] + 1;
      if (!rowByPersonId.has(id) || row < rowByPersonId.get(id)) {
        rowByPersonId.set(id, row);
      }
    });
  });

  return { units, rows, depths, rowByPersonId, treeWidth: layoutWidth };
}

export default function SpouseTreeComponent({
  branchFlagsById,
  cardWidth = DEFAULT_CARD_WIDTH,
  childrenByPerson,
  collapsedPersonIds = [],
  families = [],
  focusId,
  homePersonId,
  onAddChild,
  onAddParent,
  onAddSibling,
  onAddSpouse,
  onDelete,
  onEdit,
  onFocus,
  onRowHeights,
  onToggleChildren,
  onView,
  pedigreePersonId = '',
  people,
  showFormerSpouses = true,
  suppressClickRef,
  zoom = 1,
}) {
  const scene = useMemo(
    () =>
      buildScene(
        people,
        families,
        showFormerSpouses,
        focusId || homePersonId || '',
        pedigreePersonId,
        cardWidth
      ),
    [
      people,
      families,
      showFormerSpouses,
      focusId,
      homePersonId,
      pedigreePersonId,
      cardWidth,
    ]
  );

  const containerRef = useRef(null);
  const cardRefs = useRef(new Map());
  const cardRefCallbacks = useRef(new Map());
  const heartRefs = useRef(new Map());
  const collapsedPersonSet = useMemo(
    () => new Set((collapsedPersonIds || []).map(String)),
    [collapsedPersonIds]
  );
  const [edges, setEdges] = useState([]);
  const [hoveredPersonId, setHoveredPersonId] = useState('');
  const [selectedPersonId, setSelectedPersonId] = useState('');
  const [rowHeights, setRowHeights] = useState({});
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    if (onRowHeights) onRowHeights(rowHeights);
  }, [onRowHeights, rowHeights]);

  const setHeartRef = useCallback((key, node) => {
    if (node) heartRefs.current.set(key, node);
    else heartRefs.current.delete(key);
  }, []);

  const registerCard = useCallback((personId, node) => {
    const key = String(personId);
    if (node) cardRefs.current.set(key, node);
    else cardRefs.current.delete(key);
  }, []);

  const getCardRef = useCallback(
    (personId) => {
      const key = String(personId);
      if (!cardRefCallbacks.current.has(key)) {
        cardRefCallbacks.current.set(key, (node) => registerCard(key, node));
      }
      return cardRefCallbacks.current.get(key);
    },
    [registerCard]
  );

  const handleSelectPerson = useCallback((person) => {
    setSelectedPersonId(String(person?.id || ''));
  }, []);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const scale = zoom || 1;
    const containerRect = container.getBoundingClientRect();
    const descriptorById = new Map();

    scene.units.forEach((unit, childUnitIndex) => {
      const childUnit = scene.units[childUnitIndex];
      const parentUnitIndices = childUnit.parentUnits || [];

      parentUnitIndices.forEach((parentIndex) => {
        const parentUnit = scene.units[parentIndex];
        const parentNodes = parentUnit.members
          .map((m) => cardRefs.current.get(String(m.id)))
          .filter(Boolean);
        const childNodes = childUnit.members
          .map((m) => cardRefs.current.get(String(m.id)))
          .filter(Boolean);

        const parentLink = childUnit.parentLinks?.get(parentIndex);
        const edgeRelationshipStatus = parentLink?.relationshipStatus ||
          parentUnit.relationships?.find(
            (relationship) =>
              String(relationship.firstId) === String(parentLink?.parentId) ||
              String(relationship.secondId) === String(parentLink?.parentId)
          )?.status ||
          parentUnit.status ||
          'current';
        const isFormerSpouseEdge = edgeRelationshipStatus === 'former';

        const linkedChildMember = parentLink
          ? childUnit.members.find((member) => String(member.id) === parentLink.childId)
          : childUnit.members.find((member) =>
              parentUnit.members.some(
                (parentMember) =>
                  String(member.parentId || '') === String(parentMember.id) ||
                  String(member.secondParentId || '') === String(parentMember.id)
              )
            );
        const childMemberForEdge = linkedChildMember || childUnit.members[0];
        const childNode = childMemberForEdge
          ? cardRefs.current.get(String(childMemberForEdge.id))
          : childNodes[0];

        if (!parentNodes.length || !childNode) return;

        const childRect = childNode.getBoundingClientRect();
        const endX =
          (childRect.left - containerRect.left + childRect.width / 2) / scale;
        const endY = (childRect.top - containerRect.top) / scale;

        const parentNode =
          (parentLink?.parentId &&
            cardRefs.current.get(String(parentLink.parentId))) ||
          parentNodes[0];
        const parentRect = parentNode.getBoundingClientRect();
        const startX =
          (parentRect.left - containerRect.left + parentRect.width / 2) / scale;
        const startY = (parentRect.bottom - containerRect.top) / scale;

        // Couple units connect through the heart between the spouses;
        // single cards connect straight from the card itself.
        let junctionX = startX;
        let junctionY = startY;
        let junctionHeartKey = null;
        if (parentUnit.members.length > 1) {
          const relationshipContext = parentLink?.relationshipContext;
          const firstIndex = relationshipContext?.firstId
            ? parentUnit.members.findIndex(
                (member) => String(member.id) === String(relationshipContext.firstId)
              )
            : -1;
          const secondIndex = relationshipContext?.secondId
            ? parentUnit.members.findIndex(
                (member) => String(member.id) === String(relationshipContext.secondId)
              )
            : -1;

          let heartNode = null;
          let heartKey = null;
          if (firstIndex >= 0 && secondIndex >= 0 && firstIndex !== secondIndex) {
            const leftMember = parentUnit.members[Math.min(firstIndex, secondIndex)];
            const rightMember = parentUnit.members[Math.max(firstIndex, secondIndex)];
            heartKey = `heart-${parentUnit.id}-${leftMember.id}-${rightMember.id}`;
            heartNode = heartRefs.current.get(heartKey);
          }

          if (!heartNode) {
            // Fall back to the heart nearest the linked parent card so the
            // connector never attaches to an unrelated marriage.
            const heartEntries = [...heartRefs.current.entries()].filter(
              ([key]) => key.startsWith(`heart-${parentUnit.id}-`)
            );
            const parentCardNode = parentLink?.parentId
              ? cardRefs.current.get(String(parentLink.parentId))
              : null;

            if (heartEntries.length <= 1 || !parentCardNode) {
              heartNode = heartEntries[0] ? heartEntries[0][1] : null;
              heartKey = heartEntries[0] ? heartEntries[0][0] : null;
            } else {
              const parentCardRect = parentCardNode.getBoundingClientRect();
              const parentCenterX = parentCardRect.left + parentCardRect.width / 2;
              let bestEntry = null;

              heartEntries.forEach((entry) => {
                const rect = entry[1].getBoundingClientRect();
                const centerX = rect.left + rect.width / 2;
                const distance = Math.abs(centerX - parentCenterX);
                if (!bestEntry || distance < bestEntry.distance) {
                  bestEntry = { entry, distance };
                }
              });

              heartNode = bestEntry ? bestEntry.entry[1] : null;
              heartKey = bestEntry ? bestEntry.entry[0] : null;
            }
          }

          if (heartNode) {
            const heartRect = heartNode.getBoundingClientRect();
            junctionX = (heartRect.left - containerRect.left + heartRect.width / 2) / scale;
            junctionY = (heartRect.bottom - containerRect.top) / scale;
          }
          junctionHeartKey = heartKey;
        }

        const connector = {
          id: `edge-${parentIndex}-${childUnitIndex}`,
          parentIndex,
          childUnitIndex,
          parentDepth: scene.depths[parentIndex] || 0,
          childDepth: scene.depths[childUnitIndex] || 0,
          parentBottom: (parentRect.bottom - containerRect.top) / scale,
          junctionX,
          junctionY,
          endX,
          endY,
          isFormerSpouseEdge,
          heartKey: junctionHeartKey,
          parentIds: parentLink?.parentIds?.length
            ? parentLink.parentIds
            : parentLink?.parentId
              ? [String(parentLink.parentId)]
              : parentUnit.members
                  .slice(0, 1)
                  .map((member) => String(member.id)),
          childId: parentLink?.childId
            ? String(parentLink.childId)
            : childMemberForEdge
              ? String(childMemberForEdge.id)
              : null,
        };
        descriptorById.set(connector.id, connector);
      });
    });

    // Every child link leaves its marriage heart, runs down to a lane in the
    // empty gap, across to the child column and down into the child. Lanes are
    // allocated per gap so two different families never share one horizontal.
    // Edges that skip a generation get a reserved vertical channel between
    // card groups, so they never cut through a heart or a card in between.
    const descriptors = [...descriptorById.values()];

    const rowTops = new Map();
    const rowBottoms = new Map();
    const rowColumns = new Map();

    scene.units.forEach((unit, unitIndex) => {
      const depth = scene.depths[unitIndex] || 0;
      let left = Infinity;
      let right = -Infinity;

      unit.members.forEach((member) => {
        const node = cardRefs.current.get(String(member.id));
        if (!node) return;
        const rect = node.getBoundingClientRect();
        const cardLeft = (rect.left - containerRect.left) / scale;
        const cardRight = (rect.right - containerRect.left) / scale;
        const cardTop = (rect.top - containerRect.top) / scale;
        const cardBottom = (rect.bottom - containerRect.top) / scale;
        left = Math.min(left, cardLeft);
        right = Math.max(right, cardRight);
        rowTops.set(
          depth,
          Math.min(rowTops.has(depth) ? rowTops.get(depth) : Infinity, cardTop)
        );
        rowBottoms.set(
          depth,
          Math.max(rowBottoms.has(depth) ? rowBottoms.get(depth) : 0, cardBottom)
        );
      });

      if (!Number.isFinite(left)) return;
      if (!rowColumns.has(depth)) rowColumns.set(depth, []);
      rowColumns.get(depth).push({ left, right });
    });

    // Card groups (hearts and spouse lines live inside them) that a long
    // edge must not cross, merged into one sorted list.
    const channelBlockers = (fromDepth, toDepth) => {
      const blocked = [];
      for (let depth = fromDepth + 1; depth < toDepth; depth += 1) {
        (rowColumns.get(depth) || []).forEach((column) => {
          blocked.push({ left: column.left - 14, right: column.right + 14 });
        });
      }
      blocked.sort((first, second) => first.left - second.left);

      const merged = [];
      blocked.forEach((interval) => {
        const previous = merged[merged.length - 1];
        if (previous && interval.left <= previous.right) {
          previous.right = Math.max(previous.right, interval.right);
        } else {
          merged.push({ ...interval });
        }
      });
      return merged;
    };

    const usedChannels = [];
    const channelFor = (descriptor) => {
      const blocked = channelBlockers(
        descriptor.parentDepth,
        descriptor.childDepth
      );
      const ideal = descriptor.endX;

      const isFree = (candidate) => {
        if (candidate < 16) return false;
        const insideBlocked = blocked.some(
          (interval) => candidate > interval.left && candidate < interval.right
        );
        if (insideBlocked) return false;
        return !usedChannels.some((used) => Math.abs(used - candidate) < 14);
      };

      let channel = ideal;
      if (!isFree(channel)) {
        let found = null;
        for (let offset = 14; offset <= 420 && found == null; offset += 14) {
          const before = ideal - offset;
          if (isFree(before)) {
            found = before;
            break;
          }
          const after = ideal + offset;
          if (isFree(after)) {
            found = after;
            break;
          }
        }
        channel = found == null ? ideal : found;
      }

      usedChannels.push(channel);
      return channel;
    };

    const segments = [];
    const channelById = new Map();

    descriptors.forEach((descriptor) => {
      const skipsRows = descriptor.childDepth - descriptor.parentDepth > 1;
      const straight =
        !skipsRows && Math.abs(descriptor.endX - descriptor.junctionX) < 0.5;

      if (straight) return;

      if (skipsRows) {
        const channelX = channelFor(descriptor);
        channelById.set(descriptor.id, channelX);
        const heartGroup = `p${descriptor.parentIndex}:${Math.round(
          descriptor.junctionX
        )}`;
        if (Math.abs(channelX - descriptor.junctionX) >= 1) {
          segments.push({
            gapDepth: descriptor.parentDepth,
            group: heartGroup,
            x1: descriptor.junctionX,
            x2: channelX,
          });
        }
        if (Math.abs(descriptor.endX - channelX) >= 1) {
          segments.push({
            gapDepth: descriptor.childDepth - 1,
            group: `e${descriptor.id}`,
            x1: channelX,
            x2: descriptor.endX,
          });
        }
        return;
      }

      if (Math.abs(descriptor.endX - descriptor.junctionX) < 1) return;

      segments.push({
        gapDepth: descriptor.parentDepth,
        group: `p${descriptor.parentIndex}:${Math.round(descriptor.junctionX)}`,
        x1: descriptor.junctionX,
        x2: descriptor.endX,
      });
    });

    const gapGroups = new Map();
    segments.forEach((segment) => {
      if (!gapGroups.has(segment.gapDepth)) {
        gapGroups.set(segment.gapDepth, new Map());
      }
      const groups = gapGroups.get(segment.gapDepth);
      const left = Math.min(segment.x1, segment.x2);
      const right = Math.max(segment.x1, segment.x2);
      const existing = groups.get(segment.group);
      if (existing) {
        existing.left = Math.min(existing.left, left);
        existing.right = Math.max(existing.right, right);
      } else {
        groups.set(segment.group, { left, right });
      }
    });

    const laneYByKey = new Map();

    gapGroups.forEach((groups, gapDepth) => {
      const list = [...groups.entries()].map(([group, interval]) => ({
        group,
        ...interval,
      }));
      list.sort(
        (first, second) =>
          first.left - second.left || first.right - second.right
      );

      const laneEnds = [];
      const laneOf = new Map();

      list.forEach((interval) => {
        let lane = laneEnds.findIndex((end) => end <= interval.left - 10);
        if (lane < 0) {
          lane = laneEnds.length;
          laneEnds.push(interval.right);
        } else {
          laneEnds[lane] = Math.max(laneEnds[lane], interval.right);
        }
        if (lane >= MAX_ROUTING_LANES) {
          // Extremely dense rows reuse the last lane instead of drawing lines
          // outside the gap.
          lane = MAX_ROUTING_LANES - 1;
        }
        laneOf.set(interval.group, lane);
      });

      const top = rowBottoms.get(gapDepth);
      const bottom = rowTops.get(gapDepth + 1);
      if (top == null || bottom == null || bottom <= top) return;

      const laneCount = Math.max(
        1,
        Math.min(laneEnds.length, MAX_ROUTING_LANES)
      );
      list.forEach((interval) => {
        const lane = laneOf.get(interval.group) || 0;
        laneYByKey.set(
          `${gapDepth}:${interval.group}`,
          top + ((bottom - top) * (lane + 1)) / (laneCount + 1)
        );
      });
    });

    const nextEdges = descriptors.map((descriptor) => {
      const skipsRows = descriptor.childDepth - descriptor.parentDepth > 1;
      const straight =
        !skipsRows && Math.abs(descriptor.endX - descriptor.junctionX) < 0.5;
      const midGapY =
        descriptor.parentBottom +
        (descriptor.endY - descriptor.parentBottom) / 2;
      const heartGroup = `p${descriptor.parentIndex}:${Math.round(
        descriptor.junctionX
      )}`;

      let path;

      if (straight) {
        path = `M ${descriptor.junctionX} ${descriptor.junctionY} V ${descriptor.endY}`;
      } else if (skipsRows) {
        const channelX =
          channelById.get(descriptor.id) ?? descriptor.endX;
        const laneA =
          laneYByKey.get(`${descriptor.parentDepth}:${heartGroup}`) ??
          midGapY;
        const laneB =
          laneYByKey.get(
            `${descriptor.childDepth - 1}:e${descriptor.id}`
          ) ?? descriptor.endY - 28;
        path = `M ${descriptor.junctionX} ${descriptor.junctionY} V ${laneA} H ${channelX} V ${laneB} H ${descriptor.endX} V ${descriptor.endY}`;
      } else {
        const laneY =
          laneYByKey.get(`${descriptor.parentDepth}:${heartGroup}`) ??
          midGapY;
        path = `M ${descriptor.junctionX} ${descriptor.junctionY} V ${laneY} H ${descriptor.endX} V ${descriptor.endY}`;
      }

      return {
        id: descriptor.id,
        path,
        isFormerSpouseEdge: descriptor.isFormerSpouseEdge,
        parentIds: descriptor.parentIds || [],
        childId: descriptor.childId ?? null,
        heartKey: descriptor.heartKey || null,
      };
    });

    setEdges(nextEdges);

    const measuredRowHeights = {};
    scene.units.forEach((unit, unitIndex) => {
      const depth = scene.depths[unitIndex] || 0;
      const measuredHeights = unit.members
        .map((member) => {
          const node = cardRefs.current.get(String(member.id));
          return node ? node.getBoundingClientRect().height / scale : 0;
        })
        .filter(Boolean);
      if (measuredHeights.length) {
        measuredRowHeights[depth] = Math.max(
          measuredRowHeights[depth] || 0,
          ...measuredHeights
        );
      }
    });

    if (JSON.stringify(measuredRowHeights) !== JSON.stringify(rowHeights)) {
      setRowHeights(measuredRowHeights);
    }

    // The SVG sizes itself from the container's own box, never from its own
    // scroll extent. Using scrollWidth/scrollHeight here made a wide tree's
    // SVG keep the container stretched after switching to a narrow branch.
    setSize({
      width: container.clientWidth,
      height: container.clientHeight,
    });
  }, [rowHeights, scene, zoom]);

  useLayoutEffect(() => {
    measure();
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measure());
    observer.observe(container);
    cardRefs.current.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [measure]);

  useEffect(() => {
    const handleResize = () => measure();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [measure]);

  const uniformRowHeight = useMemo(
    () => Math.max(126, ...Object.values(rowHeights)),
    [rowHeights]
  );

  const activePersonId = resolveHighlightId(hoveredPersonId, selectedPersonId);

  // The selected card can disappear when the tree, focus, collapse state or
  // generation depth changes. Never keep highlighting a person who is gone.
  useEffect(() => {
    if (!selectedPersonId) return;
    const stillVisible = people.some(
      (person) => String(person.id) === String(selectedPersonId)
    );
    if (!stillVisible) setSelectedPersonId('');
  }, [people, selectedPersonId]);

  // Escape offers a second way to clear the selection; selecting another card
  // remains the primary one.
  useEffect(() => {
    if (!selectedPersonId) return undefined;
    const handleEscape = (event) => {
      if (event.key === 'Escape') setSelectedPersonId('');
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [selectedPersonId]);

  const activeParentPairs = useMemo(
    () => parentPairKeys(families, activePersonId),
    [families, activePersonId]
  );

  const activeParentHearts = useMemo(
    () => parentHeartKeys(edges, activePersonId),
    [edges, activePersonId]
  );

  const activeHasRelations = useMemo(() => {
    if (!activePersonId) return false;
    const id = String(activePersonId);
    if (edges.some((edge) => edgeInvolvesPerson(edge, id))) return true;
    return scene.units.some((unit) =>
      (unit.relationships || []).some(
        (relationship) =>
          String(relationship.firstId) === id ||
          String(relationship.secondId) === id
      )
    );
  }, [edges, activePersonId, scene]);

  // Highlighted connectors get their own layer above the rows; see
  // .spouse-edges-highlight.
  const edgeEntries = orderEdgesForHighlight(edges, activePersonId);
  const plainEdges = edgeEntries.filter((entry) => !entry.highlighted);
  const highlightedEdges = edgeEntries.filter((entry) => entry.highlighted);

  return (
    <div
      className={`spouse-tree${activeHasRelations ? ' is-hovering' : ''}`}
      onMouseLeave={() => setHoveredPersonId('')}
      onMouseOver={(event) => {
        const card = event.target.closest('[data-person-id]');
        if (card) {
          setHoveredPersonId(card.getAttribute('data-person-id'));
          return;
        }
        // Keep the highlight while the pointer crosses the relation lines
        // themselves; only empty canvas clears it.
        if (
          event.target.closest(
            '.spouse-link, .spouse-link-behind, .spouse-gap-heart'
          )
        ) {
          return;
        }
        setHoveredPersonId('');
      }}
      ref={containerRef}
      role="list"
      style={scene.treeWidth ? { width: `${scene.treeWidth}px` } : undefined}
    >
      <svg
        aria-hidden="true"
        className="spouse-edges"
        height={size.height}
        width={size.width}
      >
        {plainEdges.map(({ edge }) => (
          <path
            className={
              edge.isFormerSpouseEdge ? 'is-former-spouse' : undefined
            }
            d={edge.path}
            key={edge.id}
          />
        ))}
      </svg>
      {highlightedEdges.length > 0 && (
        <svg
          aria-hidden="true"
          className="spouse-edges spouse-edges-highlight"
          height={size.height}
          width={size.width}
        >
          {highlightedEdges.map(({ edge }) => (
            <path
              className={
                [
                  'is-highlighted',
                  edge.isFormerSpouseEdge ? 'is-former-spouse' : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              d={edge.path}
              key={edge.id}
            />
          ))}
        </svg>
      )}

      {scene.rows.map((row, depth) => (
        <div
          className="spouse-generation"
          key={`generation-${depth}`}
          role="presentation"
          style={{ height: `${uniformRowHeight}px` }}
        >
          {row.map((unitIndex) => {
            const unit = scene.units[unitIndex];
            const unitRelationships = unit.relationships || [];
            const formerMemberIds =
              unit.formerMemberIds || new Set();

            // Partners who are not beside each other are connected behind the
            // cards. The line is drawn only inside the gaps between cards, on
            // its own height, so it never covers a card border or merges with
            // the neighbouring marriage line.
            const behindLinks = unitRelationships
              .map((relationship) => {
                const firstIndex = unit.members.findIndex(
                  (member) => String(member.id) === String(relationship.firstId)
                );
                const secondIndex = unit.members.findIndex(
                  (member) => String(member.id) === String(relationship.secondId)
                );
                if (firstIndex < 0 || secondIndex < 0) return null;
                if (Math.abs(firstIndex - secondIndex) === 1) return null;

                const leftIndex = Math.min(firstIndex, secondIndex);
                const rightIndex = Math.max(firstIndex, secondIndex);
                const gapIndex = unit.heartGapByPair?.get(
                  pairKeyOf(relationship.firstId, relationship.secondId)
                );
                if (gapIndex == null) return null;

                const width = unit.cardWidth || cardWidth;
                const segments = [];
                for (let index = leftIndex; index < rightIndex; index += 1) {
                  const left = unit.memberCenters[index] + width / 2;
                  const right = unit.memberCenters[index + 1] - width / 2;
                  if (right - left < 1) continue;
                  segments.push({ left, width: right - left });
                }
                if (!segments.length) return null;

                return {
                  key: `behind-${relationship.firstId}-${relationship.secondId}`,
                  heartKey: `heart-${unit.id}-${unit.members[leftIndex].id}-${unit.members[rightIndex].id}`,
                  highlighted:
                    Boolean(activePersonId) &&
                    (String(relationship.firstId) === String(activePersonId) ||
                      String(relationship.secondId) === String(activePersonId) ||
                      activeParentPairs.has(
                        pairKeyOf(relationship.firstId, relationship.secondId)
                      ) ||
                      activeParentHearts.has(
                        `heart-${unit.id}-${unit.members[leftIndex].id}-${unit.members[rightIndex].id}`
                      )),
                  segments,
                  heartX:
                    (unit.memberCenters[gapIndex] +
                      unit.memberCenters[gapIndex + 1]) /
                    2,
                  broken: relationship.status === 'former',
                  former: relationship.status === 'former',
                };
              })
              .filter(Boolean);

            return (
              <div
                className={`spouse-unit${unit.members.length > 1 ? ' is-couple' : ''}`}
                key={unit.id}
                role="listitem"
                style={{ left: `${unit.x || 0}px` }}
              >
                {behindLinks.map((link) =>
                  link.segments.map((segment, segmentIndex) => (
                    <span
                      aria-hidden="true"
                      className={`spouse-link-behind${link.former ? ' is-former' : ''}${
                        link.highlighted ? ' is-highlighted' : ''
                      }`}
                      key={`${link.key}-line-${segmentIndex}`}
                      style={{
                        left: `${segment.left}px`,
                        width: `${segment.width}px`,
                        top: 'calc(50% - 5px)',
                      }}
                    />
                  ))
                )}
                {unit.members.map((member, memberIndex) => {
                  const previousMember = memberIndex > 0 ? unit.members[memberIndex - 1] : null;
                  const relationship = previousMember
                    ? unit.relationshipByPair?.get(
                        pairKeyOf(previousMember.id, member.id)
                      )
                    : null;
                  const isFormerLink = relationship?.status === 'former';
                  const heartKey = previousMember
                    ? `heart-${unit.id}-${previousMember.id}-${String(member.id)}`
                    : null;

                  return (
                    <Fragment key={String(member.id)}>
                      {previousMember && (
                        <span
                          aria-hidden="true"
                          className={`spouse-link${
                            relationship ? '' : ' is-empty'
                          }${isFormerLink ? ' is-former' : ''}${
                            activePersonId &&
                            (String(previousMember.id) === String(activePersonId) ||
                              String(member.id) === String(activePersonId) ||
                              (relationship &&
                                activeParentPairs.has(
                                  pairKeyOf(previousMember.id, member.id)
                                )) ||
                              (heartKey && activeParentHearts.has(heartKey)))
                              ? ' is-highlighted'
                              : ''
                          }`}
                          style={{
                            width: `${
                              unit.linkWidths?.[memberIndex - 1] ||
                              SPOUSE_LINK_WIDTH
                            }px`,
                          }}
                        >
                          {relationship && (
                            <span
                              className="spouse-link-heart"
                              ref={(node) => setHeartRef(heartKey, node)}
                            >
                              <HeartIcon broken={isFormerLink} />
                            </span>
                          )}
                        </span>
                      )}
                      <PersonCard
                        cardRef={getCardRef(member.id)}
                        childCount={
                          childrenByPerson?.get(String(member.id))?.size || 0
                        }
                        childrenHidden={collapsedPersonSet.has(String(member.id))}
                        hasBranch={Boolean(branchFlagsById?.get(String(member.id))?.hasBranch)}
                        isHome={String(homePersonId || '') === String(member.id)}
                        isSelected={String(selectedPersonId) === String(member.id)}
                        muted={formerMemberIds.has(String(member.id))}
                        onAddChild={onAddChild}
                        onAddParent={onAddParent}
                        onAddSibling={onAddSibling}
                        onAddSpouse={onAddSpouse}
                        onDelete={onDelete}
                        onEdit={onEdit}
                        onFocus={onFocus}
                        onSelect={handleSelectPerson}
                        onToggleChildren={onToggleChildren}
                        onView={onView}
                        person={member}
                        showSpouseName={false}
                        spouseStatus={relationship?.status || unit.status}
                        suppressClickRef={suppressClickRef}
                      />
                    </Fragment>
                  );
                })}
                {behindLinks.map((link) => (
                  <span
                    aria-hidden="true"
                    className={`spouse-gap-heart${
                      link.highlighted ? ' is-highlighted' : ''
                    }`}
                    key={`${link.key}-heart`}
                    ref={(node) => setHeartRef(link.heartKey, node)}
                    style={{
                      left: `${link.heartX}px`,
                      top: 'calc(50% - 5px)',
                    }}
                  >
                    <span className="spouse-link-heart">
                      <HeartIcon broken={link.broken} />
                    </span>
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
