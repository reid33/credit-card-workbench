import NumberFlow from '@number-flow/react';
import { cn } from './components';
import { usePrivacy } from './privacy';

const supportsWaapi = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';

/**
 * 金融级克制数字滚动组件：
 * - 统一以整数分 (cents) 传入，内部唯一换算为元，杜绝 100 倍单位错乱；
 * - 隐私遮蔽开启时立即卸载 NumberFlow、零退出动画直出遮蔽符，防止明文短暂残留；
 * - 在 jsdom / 不支持 WAAPI 的测试环境下自动降级为纯文本渲染。
 */
export function AnimatedMoney({
  cents,
  signed = false,
  className,
}: {
  cents: number;
  signed?: boolean;
  className?: string;
}) {
  const { hidden, formatCents } = usePrivacy();

  if (hidden || !supportsWaapi || !Number.isFinite(cents)) {
    return <span className={cn('tabular-nums', className)}>{formatCents(cents, signed)}</span>;
  }

  return (
    <NumberFlow
      value={cents / 100}
      locales="zh-CN"
      format={{
        style: 'currency',
        currency: 'CNY',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
        signDisplay: signed ? 'always' : 'auto',
      }}
      transformTiming={{ duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
      spinTiming={{ duration: 360, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }}
      opacityTiming={{ duration: 200, easing: 'ease-out' }}
      className={cn('tabular-nums', className)}
    />
  );
}
