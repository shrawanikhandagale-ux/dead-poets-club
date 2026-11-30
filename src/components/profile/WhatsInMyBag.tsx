import React, { useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import {
  Feather,
  BookOpen,
  Flower2,
  Coffee,
  Bookmark,
  Watch,
  Glasses,
  KeyRound,
} from 'lucide-react';

export interface BagItemDef {
  id: string;
  title: string;
  color: string;
  icon: React.FC<{ className?: string }>;
}

export const BAG_ITEM_CATALOG: BagItemDef[] = [
  { id: 'fountain_pen', title: 'Fountain Pen', color: '#4B3227', icon: Feather },
  { id: 'pocket_verse', title: 'Pocket Verse', color: '#6E3E44', icon: BookOpen },
  { id: 'pressed_violet', title: 'Pressed Violet', color: '#592938', icon: Flower2 },
  { id: 'earl_grey', title: 'Tea Tin', color: '#3A4435', icon: Coffee },
  { id: 'brass_bookmark', title: 'Brass Bookmark', color: '#755151', icon: Bookmark },
  { id: 'pocket_watch', title: 'Pocket Watch', color: '#6E543B', icon: Watch },
  { id: 'spectacles', title: 'Spectacles', color: '#233242', icon: Glasses },
  { id: 'library_key', title: 'Library Key', color: '#443223', icon: KeyRound },
];

interface WhatsInMyBagProps {
  selectedIds: string[];
  isOwner: boolean;
  onSave?: (nextIds: string[]) => Promise<void>;
}

export const WhatsInMyBag: React.FC<WhatsInMyBagProps> = ({
  selectedIds,
  isOwner,
  onSave,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [saving, setSaving] = useState(false);

  const selectedDefs = BAG_ITEM_CATALOG.filter(item => selectedIds.includes(item.id)).slice(0, 6);

  const toggleItem = async (id: string) => {
    if (!isOwner || !onSave || saving) return;
    const exists = selectedIds.includes(id);
    const next = exists
      ? selectedIds.filter(x => x !== id)
      : selectedIds.length >= 6
      ? selectedIds
      : [...selectedIds, id];
    setSaving(true);
    try {
      await onSave(next);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-4 bg-[#FCF8F2] border-2 border-[#443223] rounded-lg shadow-[3px_3px_0px_#443223] flex flex-col items-center gap-3">
      <div className="w-full flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold">
          What&apos;s in My Bag?
        </span>
        {isOwner && (
          <button
            type="button"
            onClick={() => {
              setIsPicking(p => !p);
              if (!isOpen) setIsOpen(true);
            }}
            className="font-mono text-[10px] underline text-[#72583E] hover:text-[#443223] cursor-pointer"
          >
            {isPicking ? 'Done' : 'Pack'}
          </button>
        )}
      </div>

      {/* Pop-out Items Row (no text descriptions or labels) */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 12, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: 8, scale: 0.92 }}
            transition={{ duration: 0.22 }}
            className="flex flex-wrap items-center justify-center gap-2 min-h-[40px]"
          >
            {selectedDefs.length === 0 ? (
              <span className="font-mono text-[10px] text-[#A08670] italic">
                Empty satchel
              </span>
            ) : (
              selectedDefs.map((item, idx) => {
                const Icon = item.icon;
                return (
                  <motion.div
                    key={item.id}
                    aria-label={item.title}
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 14, rotate: -6 }}
                    animate={{ opacity: 1, y: 0, rotate: idx % 2 === 0 ? -3 : 3 }}
                    transition={{ delay: prefersReducedMotion ? 0 : idx * 0.05, type: 'spring', stiffness: 320, damping: 18 }}
                    className="w-9 h-9 rounded-full border-2 border-[#443223] shadow-[2px_2px_0px_#443223] flex items-center justify-center text-[#FAF3E8]"
                    style={{ backgroundColor: item.color }}
                  >
                    <Icon className="w-4 h-4" />
                  </motion.div>
                );
              })
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Illustrated Satchel Button */}
      <button
        type="button"
        onClick={() => setIsOpen(o => !o)}
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Close satchel' : 'Open satchel'}
        className="group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#755151] rounded-lg p-1 cursor-pointer"
      >
        <svg
          width="68"
          height="54"
          viewBox="0 0 68 54"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={prefersReducedMotion ? '' : 'transition-transform duration-200 group-hover:-translate-y-0.5'}
        >
          {/* Strap */}
          <path d="M22 14C22 7 46 7 46 14" stroke="#443223" strokeWidth="3" strokeLinecap="round" />
          {/* Bag Body */}
          <rect x="8" y="14" width="52" height="34" rx="6" fill="#8C6245" stroke="#443223" strokeWidth="2.5" />
          {/* Flap */}
          <path
            d={isOpen ? 'M8 18C8 14 12 12 16 12H52C56 12 60 14 60 18L56 24H12L8 18Z' : 'M8 18C8 14 12 14 16 14H52C56 14 60 14 60 18L56 30H12L8 18Z'}
            fill="#6E4730"
            stroke="#443223"
            strokeWidth="2.5"
          />
          {/* Brass Clasp */}
          <rect x="30" y={isOpen ? 21 : 27} width="8" height="6" rx="1.5" fill="#E4A853" stroke="#443223" strokeWidth="1.8" />
        </svg>
      </button>

      {/* Compact Item Picker (Owner Only, Icon Buttons Only) */}
      {isOwner && isPicking && (
        <div className="w-full pt-2 border-t border-dashed border-[#A08670] flex flex-wrap justify-center gap-1.5">
          {BAG_ITEM_CATALOG.map(item => {
            const Icon = item.icon;
            const active = selectedIds.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                disabled={saving || (!active && selectedIds.length >= 6)}
                onClick={() => toggleItem(item.id)}
                aria-pressed={active}
                aria-label={item.title}
                className={`w-8 h-8 rounded border-2 flex items-center justify-center cursor-pointer transition-all disabled:opacity-40 ${
                  active
                    ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[1.5px_1.5px_0px_#443223]'
                    : 'bg-[#FFF9F3] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
