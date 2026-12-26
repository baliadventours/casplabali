import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Compass, Sparkles, Calendar, User, MessageCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import { auth } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';

export default function MobileNav() {
  const location = useLocation();
  const path = location.pathname;
  const [user, setUser] = useState<any>(null);

  useEffect(() => {
    return onAuthStateChanged(auth, setUser);
  }, []);

  const navItems = [
    { label: 'Explore', path: '/', icon: Compass },
    { label: 'Inspire', path: '/blog', icon: Sparkles },
    { label: 'Plan', path: '/planner', icon: Calendar },
    { label: 'Chat', icon: MessageCircle, isAction: true },
    { label: 'Account', path: '/customer/dashboard', icon: User },
  ];

  const handleAction = (item: any) => {
    if (item.label === 'Chat') {
      window.dispatchEvent(new CustomEvent('chat:toggle'));
    }
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] inset-x-3.5 z-[60] flex items-center justify-center pointer-events-none md:hidden no-print"
    >
      <div className="w-full max-w-[390px] h-[64px] bg-white/95 backdrop-blur-md border border-[#E9E7E0] rounded-full shadow-[0_8px_28px_rgba(24,24,22,0.10)] px-1.5 flex items-center justify-between gap-0.5 pointer-events-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = !item.isAction && (path === item.path || (item.path !== '/' && path.startsWith(item.path!)));

          if (item.isAction) {
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => handleAction(item)}
                className="relative flex-1 min-w-0 h-[52px] rounded-full flex flex-col items-center justify-center gap-0.5 transition-all text-[#6E6C64] hover:text-[#181816] cursor-pointer"
              >
                <Icon className="h-[20px] w-[20px] stroke-[1.9]" />
                <span className="text-[10.5px] font-semibold leading-none truncate max-w-full px-1">
                  {item.label}
                </span>
              </button>
            );
          }

          // Redirect to login if guest and clicking protected route
          const targetPath = (!user && item.path !== '/' && item.path !== '/blog') ? '/login' : item.path!;

          return (
            <Link
              key={item.path}
              to={targetPath}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                "relative flex-1 min-w-0 h-[52px] rounded-full flex flex-col items-center justify-center gap-0.5 transition-all",
                isActive
                  ? "bg-[#ECEAE3] text-[#181816]"
                  : "text-[#6E6C64] hover:text-[#181816]"
              )}
            >
              <Icon className={cn("h-[20px] w-[20px]", isActive ? "stroke-[2.4] text-[#008C76]" : "stroke-[1.9]")} />
              <span className={cn(
                "text-[10.5px] leading-none truncate max-w-full px-1",
                isActive ? "font-extrabold text-[#181816]" : "font-semibold text-[#6E6C64]"
              )}>
                {item.label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
