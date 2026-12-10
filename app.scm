;;; app.scm -- the whole application: state, logic and the UI's markup.
;;;
;;; Protocol (one S-expression per line, strictly request/response):
;;;   stdin   an event, e.g. (init "WebUI") (inc) (add "milk") (toggle 2)
;;;           (init's optional string names the platform, for the heading)
;;;   stdout  the complete view as SXML, e.g. (div (@ (class "app")) ...)
;;;
;;; The host never interprets the view; the JS side renders SXML to DOM.
;;; Attributes understood by the renderer:
;;;   (on-click "(event ...)")  the click sends this event verbatim
;;;   (on-submit "name")        the submit sends (name "field1" "field2" ...)

(import (scheme base) (scheme read) (scheme write) (scheme file)
        (scheme char) (scheme time))

;; ---------------------------------------------------------------- state

(define store "todos.dat")
(define count 0)
(define todos '())          ; list of (text done?)
(define calc-result #f)     ; string or #f
(define fib-n "27")         ; what the fib input shows
(define last-error #f)      ; string or #f
(define platform #f)        ; string or #f, from (init "...")

;; ---------------------------------------------------------------- helpers

(define (string-trim s)
  (let* ([n (string-length s)]
         [b (let loop ([i 0])
              (if (and (< i n) (char-whitespace? (string-ref s i))) (loop (+ i 1)) i))]
         [e (let loop ([i n])
              (if (and (> i b) (char-whitespace? (string-ref s (- i 1)))) (loop (- i 1)) i))])
    (substring s b e)))

(define (map-indexed f lst)
  (let loop ([l lst] [i 0] [acc '()])
    (if (null? l) (reverse acc) (loop (cdr l) (+ i 1) (cons (f i (car l)) acc)))))

(define (remove-at lst k)
  (let loop ([l lst] [i 0])
    (cond [(null? l) '()]
          [(= i k) (cdr l)]
          [else (cons (car l) (loop (cdr l) (+ i 1)))])))

(define (update-at lst k f)
  (map-indexed (lambda (i x) (if (= i k) (f x) x)) lst))

(define (fib n) (if (< n 2) n (+ (fib (- n 1)) (fib (- n 2)))))

;; ---------------------------------------------------------------- persistence

(define (load-todos!)
  (when (file-exists? store)
    (let ([v (call-with-input-file store read)])
      (when (list? v) (set! todos v)))))

(define (save-todos!)
  (call-with-output-file store (lambda (p) (write todos p) (newline p))))

;; ---------------------------------------------------------------- update

(define (handle! ev)
  (set! last-error #f)
  (case (car ev)
    [(init)   (when (and (pair? (cdr ev)) (string? (cadr ev)))
                (set! platform (cadr ev)))
              (load-todos!)]
    [(inc)    (set! count (+ count 1))]
    [(dec)    (set! count (- count 1))]
    [(reset)  (set! count 0)]
    [(add)    (let ([t (string-trim (cadr ev))])
                (unless (string=? t "")
                  (set! todos (append todos (list (list t #f))))
                  (save-todos!)))]
    [(toggle) (set! todos (update-at todos (cadr ev)
                                     (lambda (t) (list (car t) (not (cadr t))))))
              (save-todos!)]
    [(remove) (set! todos (remove-at todos (cadr ev)))
              (save-todos!)]
    [(clear-done) (set! todos (let loop ([l todos])
                                (cond [(null? l) '()]
                                      [(cadr (car l)) (loop (cdr l))]
                                      [else (cons (car l) (loop (cdr l)))])))
                  (save-todos!)]
    [(fib)    (set! fib-n (string-trim (cadr ev)))
              (let ([n (string->number fib-n)])
                (if (and n (exact-integer? n) (<= 0 n 35))
                    (let* ([t0 (current-jiffy)]
                           [r (fib n)]
                           [ms (exact (round (/ (* 1000 (- (current-jiffy) t0))
                                         (jiffies-per-second))))])
                      (set! calc-result
                            (string-append "fib(" (number->string n) ") = "
                                           (number->string r) "  computed in "
                                           (number->string ms) " ms")))
                    (set! last-error "n must be an integer from 0 to 35")))]
    [else (set! last-error "unknown event")]))

;; ---------------------------------------------------------------- view

(define (todo-item i t)
  (let ([idx (number->string i)])
    `(li (@ (class ,(if (cadr t) "done" "")))
       (label (input (@ (type "checkbox")
                        (on-click ,(string-append "(toggle " idx ")"))
                        ,@(if (cadr t) '((checked "")) '())))
              (span ,(car t)))
       (button (@ (class "x") (title "Delete")
                  (on-click ,(string-append "(remove " idx ")"))) "×"))))

(define (remaining)
  (let loop ([l todos] [n 0])
    (cond [(null? l) n]
          [(cadr (car l)) (loop (cdr l) n)]
          [else (loop (cdr l) (+ n 1))])))

(define (view)
  `(div (@ (class "app"))
     (h1 "Scheme" ,@(if platform `(" " (small ,(string-append "+ " platform))) '()))
     ,@(if last-error `((p (@ (class "error")) ,last-error)) '())

     (section
       (h2 "Counter")
       (div (@ (class "row"))
         (button (@ (on-click "(dec)")) "−")
         (span (@ (class "count")) ,(number->string count))
         (button (@ (on-click "(inc)")) "+")
         (button (@ (class "ghost") (on-click "(reset)")) "Reset")))

     (section
       (h2 "Todos")
       (form (@ (on-submit "add") (class "row"))
         (input (@ (name "text") (placeholder "What needs doing?")
                   (autocomplete "off") (autofocus "")))
         (button "Add"))
       (ul ,@(map-indexed todo-item todos))
       (div (@ (class "row muted"))
         (span ,(number->string (remaining)) " left · saved to " ,store)
         ,@(if (< (remaining) (length todos))
               '((button (@ (class "ghost") (on-click "(clear-done)")) "Clear done"))
               '())))

     (section
       (h2 "Compute in Scheme")
       (form (@ (on-submit "fib") (class "row"))
         (input (@ (name "n") (type "number") (value ,fib-n) (min "0") (max "35")))
         (button "fib(n)"))
       ,@(if calc-result `((p (code ,calc-result))) '()))))

;; ---------------------------------------------------------------- main loop

(define (error->string e)
  (if (error-object? e)
      (let ([p (open-output-string)])
        (write-string (error-object-message e) p)
        (for-each (lambda (x) (write-char #\space p) (write x p))
                  (error-object-irritants e))
        (get-output-string p))
      "error"))

(let loop ()
  (let ([ev (read)])
    (unless (eof-object? ev)
      (guard (e [#t (set! last-error (error->string e))])
        (if (pair? ev) (handle! ev) (set! last-error "malformed event")))
      (write (view))
      (newline)
      (flush-output-port)
      (loop))))
