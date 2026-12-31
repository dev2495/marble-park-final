// The category pages: the same look as the walk, without the 3D.
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/fraunces/opsz-italic.css';
import '@fontsource-variable/manrope';
import './style.css';
import { startEnquiry } from './enquiry';

startEnquiry(document.querySelector<HTMLFormElement>('#enquiry-form'));

const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add('is-in'); observer.unobserve(entry.target); }
}, { rootMargin: '0px 0px -6% 0px' });
document.querySelectorAll('.reveal').forEach((element) => observer.observe(element));
