let selectedRating = 5;

// After sending, the button counts down before another feedback can be sent.
// (This is only for politeness. The real limit is in the database: 9-feedback-limit.sql)
const FEEDBACK_WAIT_SECONDS = 60;

function startFeedbackCountdown() {
  const button = document.querySelector('#feedback-form [type="submit"]');
  const label = button && button.querySelector('span');
  if (!label) return;
  const tick = () => {
    let last = 0;
    try { last = Number(localStorage.getItem('thinkahead_feedback_at')) || 0; } catch (e) { /* storage blocked */ }
    const left = Math.min(FEEDBACK_WAIT_SECONDS, Math.ceil((last + FEEDBACK_WAIT_SECONDS * 1000 - Date.now()) / 1000));
    button.disabled = left > 0;
    label.textContent = left > 0 ? `Send another in ${left}s` : 'Submit Feedback';
    if (left > 0) setTimeout(tick, 1000);
  };
  tick();
}

// Handle interactive star rating clicks
document.addEventListener('DOMContentLoaded', () => {
  const stars = document.querySelectorAll('.star-btn');
  
  stars.forEach(star => {
    star.addEventListener('click', (e) => {
      selectedRating = parseInt(e.currentTarget.getAttribute('data-value'), 10);
      stars.forEach(s => {
        const val = parseInt(s.getAttribute('data-value'), 10);
        s.classList.toggle('active', val <= selectedRating);
        s.setAttribute('aria-pressed', val === selectedRating ? 'true' : 'false');
      });
    });
  });

  startFeedbackCountdown();   // still running if the page was reloaded

  // Handle feedback form submission
  const feedbackForm = document.getElementById('feedback-form');
  if (feedbackForm) {
    feedbackForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      
      const commentInput = document.getElementById('feedback-text-input');
      const comment = commentInput ? commentInput.value.trim().slice(0, 2000) : '';

      // Fallback if currentStudentUser variable isn't globally declared
      const studentName = (typeof currentStudentUser !== 'undefined' && currentStudentUser?.full_name) 
        ? currentStudentUser.full_name 
        : 'Anonymous Student';

      if (!comment) {
        alert('Please write a brief feedback or review before submitting.');
        return;
      }

      const submitButton = feedbackForm.querySelector('[type="submit"]');
      if (submitButton.disabled) return;
      submitButton.disabled = true;   // no double taps while sending

      try {
        const { error } = await supabaseClient
          .from('feedback')
          .insert([
            { 
              student_name: studentName, 
              rating: selectedRating, 
              comment: comment 
            }
          ]);

        if (error) throw error;

        try { localStorage.setItem('thinkahead_feedback_at', String(Date.now())); } catch (e) { /* storage blocked */ }
        startFeedbackCountdown();

        alert('✅ Thank you! Your feedback has been submitted.');
        feedbackForm.reset();
        
        // Reset stars back to 5
        selectedRating = 5;
        stars.forEach(s => {
          s.classList.add('active');
          s.setAttribute('aria-pressed', s.getAttribute('data-value') === '5' ? 'true' : 'false');
        });

      } catch (err) {
        submitButton.disabled = false;
        console.error('Feedback submission error:', err);
        alert(`Could not send feedback: ${err.message}`);
      }
    });
  }
});
// Home page: feedback the teacher approved. Written by the public, so plain text only.
document.addEventListener('DOMContentLoaded', async () => {
  const section = document.getElementById('public-feedback');
  const list = document.getElementById('public-feedback-list');
  if (!section || !list) return;
  try {
    const { data, error } = await supabaseClient.rpc('get_public_feedback');
    if (error || !Array.isArray(data) || !data.length) return;
    data.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'glass-card';
      card.style.padding = '16px';
      const stars = document.createElement('div');
      const rating = Math.min(5, Math.max(0, Number(item.rating) || 0));
      stars.textContent = '★'.repeat(rating) + '☆'.repeat(5 - rating);
      stars.style.color = 'var(--star-on)';
      stars.setAttribute('aria-label', rating + ' out of 5 stars');
      const text = document.createElement('p');
      text.textContent = item.comment;
      text.style.cssText = 'margin:8px 0;overflow-wrap:anywhere';
      const name = document.createElement('b');
      name.textContent = item.name;
      card.append(stars, text, name);
      list.appendChild(card);
    });
    section.classList.remove('hidden');
  } catch (e) { /* the page works without this section */ }
});
