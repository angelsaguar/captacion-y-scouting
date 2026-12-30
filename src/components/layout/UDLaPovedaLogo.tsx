import React, { useState } from 'react';

interface ClubLogoProps {
  className?: string;
  alt?: string;
}

export default function UDLaPovedaLogo({
  className = 'w-10 h-10',
  alt = 'Escudo Oficial Fitness Pro - Gestión global de equipo',
}: ClubLogoProps) {
  const [imgError, setImgError] = useState(false);

  return (
    <div
      className={`${className} flex items-center justify-center relative select-none shrink-0`}
      id="club-brand-crest"
    >
      {!imgError ? (
        <img
          src="/emblema-fitness-pro.png"
          alt={alt}
          onError={() => setImgError(true)}
          className="w-full h-full object-contain block drop-shadow-xs"
          loading="eager"
          decoding="async"
        />
      ) : (
        /* Vector fallback matching Fitness Pro crest (Navy #041E42, White #FFFFFF, Turquoise #00B4D8) */
        <svg
          viewBox="0 0 200 200"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-full h-full object-contain block"
          aria-label={alt}
        >
          <path
            d="M100 10 L176 38 V104 C176 149 141 178 100 192 C59 178 24 149 24 104 V38 L100 10 Z"
            fill="#041E42"
            stroke="#FFFFFF"
            strokeWidth="6"
          />
          <path
            d="M100 20 L166 44 V104 C166 142 135 168 100 180 C65 168 34 142 34 104 V44 L100 20 Z"
            fill="#072B61"
            stroke="#00B4D8"
            strokeWidth="2.5"
          />
          <text
            x="100"
            y="84"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="44"
            fontWeight="900"
            fontStyle="italic"
            fontFamily="system-ui, sans-serif"
          >
            AS
          </text>
          <path
            d="M46 92 C82 70 116 68 148 75"
            stroke="#00B4D8"
            strokeWidth="6"
            strokeLinecap="round"
          />
          <rect x="20" y="106" width="160" height="32" rx="6" fill="#041E42" stroke="#FFFFFF" strokeWidth="3" />
          <text
            x="76"
            y="128"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="17"
            fontWeight="900"
            fontStyle="italic"
            fontFamily="system-ui, sans-serif"
          >
            FITNESS
          </text>
          <text
            x="140"
            y="128"
            textAnchor="middle"
            fill="#00B4D8"
            fontSize="17"
            fontWeight="900"
            fontStyle="italic"
            fontFamily="system-ui, sans-serif"
          >
            PRO
          </text>
        </svg>
      )}
    </div>
  );
}

export { UDLaPovedaLogo as ClubLogo, UDLaPovedaLogo as AFELogo };
