import { Icon } from './UI';
import type { ReactNode } from 'react';

export function ListRow({
  icon,
  title,
  sub,
  right,
  onClick,
  actions,
  badge
}: {
  icon?: string;
  title: ReactNode;
  sub?: ReactNode;
  right?: ReactNode;
  onClick?: () => void;
  actions?: ReactNode;
  badge?: ReactNode;
}) {
  const content = (
    <>
      {icon && (
        <span className="list-icon">
          <Icon name={icon} size={18} />
        </span>
      )}
      <span className="list-main">
        <span className="list-title">
          {title}
          {badge}
        </span>
        {sub && <span className="list-sub">{sub}</span>}
      </span>
      {right && <span className="list-right num">{right}</span>}
      {actions && <span className="list-actions">{actions}</span>}
    </>
  );

  if (onClick) {
    return (
      <button type="button" className="list-row" onClick={onClick}>
        {content}
      </button>
    );
  }
  return <div className="list-row">{content}</div>;
}
