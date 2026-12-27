interface PlayerAvatarProps {
  name: string;
  team?: string;
  role?: 'batter' | 'bowler';
}

const SKIN_TONES = ['#f3cfb6', '#e0ac84', '#c68652', '#8d5524', '#f6d7c1'];
const HAIR_COLORS = ['#1e1b18', '#2c221e', '#4a3525', '#111827'];

function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) {
    h = (h * 31 + name.charCodeAt(i)) >>> 0;
  }
  return h;
}

function getJerseyColors(team?: string): { primary: string; collar: string } {
  if (team === 'IND') return { primary: '#1d4ed8', collar: '#f97316' };
  if (team === 'AUS') return { primary: '#eab308', collar: '#15803d' };
  return { primary: '#0f766e', collar: '#e2e8f0' };
}

export function PlayerAvatar({ name, team, role = 'batter' }: PlayerAvatarProps) {
  const hash = hashName(name);
  const skin = SKIN_TONES[hash % SKIN_TONES.length];
  const hair = HAIR_COLORS[(hash >> 3) % HAIR_COLORS.length];
  const hasBeard = (hash >> 5) % 2 === 0;
  const hairStyle = (hash >> 7) % 3;
  const jersey = getJerseyColors(team);

  return (
    <div className="player-avatar-wrap" aria-hidden="true">
      <svg width="46" height="46" viewBox="0 0 64 64" fill="none">
        {/* Background circle */}
        <circle cx="32" cy="32" r="30" fill="#eef2f7" stroke="#dbe3ee" strokeWidth="2" />
        {/* Shoulders / Jersey */}
        <path
          d="M12 59C14 47 22 43 32 43C42 43 50 47 52 59"
          fill={jersey.primary}
        />
        <path d="M26 43L32 50L38 43" fill={jersey.collar} />
        {/* Neck */}
        <rect x="27" y="36" width="10" height="9" rx="4" fill={skin} />
        {/* Head */}
        <ellipse cx="32" cy="26" rx="12" ry="14" fill={skin} />
        {/* Ears */}
        <circle cx="19.5" cy="27" r="2.6" fill={skin} />
        <circle cx="44.5" cy="27" r="2.6" fill={skin} />
        {/* Hair */}
        {hairStyle === 0 && (
          <path
            d="M20 24C20 14 26 10 32 10C38 10 44 14 44 24C42 18 37 16 32 16C27 16 22 18 20 24Z"
            fill={hair}
          />
        )}
        {hairStyle === 1 && (
          <path
            d="M20 23C19 13 26 9 33 10C40 11 45 15 44 23C40 19 36 17 31 18C26 18 22 20 20 23Z"
            fill={hair}
          />
        )}
        {hairStyle === 2 && (
          <path
            d="M20 25C20 15 25 11 32 11C39 11 44 15 44 25C41 20 37 19 32 19C27 19 23 20 20 25Z"
            fill={hair}
          />
        )}
        {/* Eyes */}
        <circle cx="27.5" cy="25.5" r="1.5" fill="#1e293b" />
        <circle cx="36.5" cy="25.5" r="1.5" fill="#1e293b" />
        {/* Eyebrows */}
        <path d="M25 22.5H30" stroke={hair} strokeWidth="1.5" strokeLinecap="round" />
        <path d="M34 22.5H39" stroke={hair} strokeWidth="1.5" strokeLinecap="round" />
        {/* Beard / Mouth */}
        {hasBeard ? (
          <path
            d="M22 29C22 36 26.5 40 32 40C37.5 40 42 36 42 29C40 33 36.5 34.5 32 34.5C27.5 34.5 24 33 22 29Z"
            fill={hair}
            opacity="0.88"
          />
        ) : null}
        <path
          d="M29 32.5C30.5 34 33.5 34 35 32.5"
          stroke="#7c2d12"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
      {role === 'bowler' && (
        <span className="avatar-role-badge" title="Bowler">
          ●
        </span>
      )}
    </div>
  );
}
