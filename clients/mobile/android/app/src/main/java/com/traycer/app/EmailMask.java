package com.traycer.app;

/**
 * Masks each email address in a text as `<email>`, by the iPhone's rule: a
 * local part of letters, marks and digits of any script plus
 * {@link #LOCAL_PART_SYMBOLS}, an at sign (`@` or the full-width `＠`), and
 * domain labels of letters, marks, digits and `-` joined by `.` or the
 * full-width and ideographic stops `．` `。` `｡`, the last label at least two
 * characters long.
 *
 * <p>It runs in the uncaught-exception path, so it costs one pass: it looks
 * only around each at sign, at most {@link #MAX_LOCAL_PART} characters back
 * and {@link #MAX_DOMAIN} ahead. A pattern match over the whole text would
 * retry from every character and grow with the square of its length.
 */
final class EmailMask {
    static final String MASK = "<email>";

    private static final int MAX_LOCAL_PART = 64;
    private static final int MAX_DOMAIN = 255;
    private static final char FULL_WIDTH_AT = '＠';
    private static final String LOCAL_PART_SYMBOLS = "._%+!#$&'*/=?^`{|}~-";
    private static final String LABEL_STOPS = ".．。｡";

    private EmailMask() {}

    static String mask(String text) {
        if (text == null || (text.indexOf('@') < 0 && text.indexOf(FULL_WIDTH_AT) < 0)) return text;
        StringBuilder masked = new StringBuilder(text.length());
        // Text before this index is already in `masked`; an address never
        // reaches back into a masked one.
        int copied = 0;
        for (int at = 0; at < text.length(); at++) {
            char c = text.charAt(at);
            if (c != '@' && c != FULL_WIDTH_AT) continue;
            int start = localPartStart(text, at, copied);
            int end = domainEnd(text, at + 1);
            if (start == at || end < 0) continue;
            masked.append(text, copied, start).append(MASK);
            copied = end;
            at = end - 1;
        }
        return masked.append(text, copied, text.length()).toString();
    }

    private static int localPartStart(String text, int at, int floor) {
        int start = at;
        while (start > floor && at - start < MAX_LOCAL_PART) {
            int codePoint = text.codePointBefore(start);
            if (!isLetterMarkOrNumber(codePoint) && LOCAL_PART_SYMBOLS.indexOf(codePoint) < 0) break;
            start -= Character.charCount(codePoint);
        }
        return start;
    }

    /**
     * The index just after the domain that starts at {@code from}: after the
     * last label of two or more characters, once at least two labels are
     * joined. -1 when there is no such domain.
     */
    private static int domainEnd(String text, int from) {
        int limit = Math.min(text.length(), from + MAX_DOMAIN);
        int end = -1;
        int labels = 0;
        int i = from;
        while (i < limit) {
            int labelStart = i;
            while (i < limit) {
                int codePoint = text.codePointAt(i);
                if (!isLetterMarkOrNumber(codePoint) && codePoint != '-') break;
                i += Character.charCount(codePoint);
            }
            if (i == labelStart) break;
            labels++;
            if (labels >= 2 && text.codePointCount(labelStart, i) >= 2) end = i;
            if (i >= limit || LABEL_STOPS.indexOf(text.charAt(i)) < 0) break;
            i++;
        }
        return end;
    }

    private static boolean isLetterMarkOrNumber(int codePoint) {
        switch (Character.getType(codePoint)) {
            case Character.UPPERCASE_LETTER:
            case Character.LOWERCASE_LETTER:
            case Character.TITLECASE_LETTER:
            case Character.MODIFIER_LETTER:
            case Character.OTHER_LETTER:
            case Character.NON_SPACING_MARK:
            case Character.ENCLOSING_MARK:
            case Character.COMBINING_SPACING_MARK:
            case Character.DECIMAL_DIGIT_NUMBER:
            case Character.LETTER_NUMBER:
            case Character.OTHER_NUMBER:
                return true;
            default:
                return false;
        }
    }
}
