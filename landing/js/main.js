/* Saphron Sua - launch site behavior (dependency-free) */

/* 1) "Sign in" -> your live app. Change to your Render URL, or
   http://localhost:5050 while testing locally. */
const APP_URL = '/app';
document.querySelectorAll('.js-signin').forEach((a) => { a.href = APP_URL; });

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* Sticky-nav hairline once scrolled. */
const nav = document.getElementById('nav');
const navScroll = () => nav && nav.classList.toggle('scrolled', window.scrollY > 8);
navScroll();
window.addEventListener('scroll', navScroll, { passive: true });

/* 4) Reveal-on-scroll. */
const io = new IntersectionObserver((entries) => {
  entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
}, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
document.querySelectorAll('.reveal').forEach((el, i) => {
  el.style.transitionDelay = `${Math.min(i % 4, 3) * 60}ms`;
  io.observe(el);
});

/* 5) Cursor tilt on EVERY screenshot - follows the pointer in any direction. */
if (!reduce) {
  document.querySelectorAll('.frame').forEach((f) => {
    f.addEventListener('pointermove', (e) => {
      const r = f.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;   // -0.5 .. 0.5
      const py = (e.clientY - r.top) / r.height - 0.5;
      const ry = (px * 18).toFixed(2);
      const rx = (-py * 15).toFixed(2);
      f.style.transform = `perspective(1200px) rotateY(${ry}deg) rotateX(${rx}deg) translateY(-4px)`;
    });
    f.addEventListener('pointerleave', () => { f.style.transform = 'perspective(1200px)'; });
  });
}
