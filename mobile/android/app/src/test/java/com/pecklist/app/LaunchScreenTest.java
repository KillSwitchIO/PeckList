package com.pecklist.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import javax.xml.parsers.DocumentBuilderFactory;
import org.junit.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * The launch screen shows the page's start-up mark from the first frame: the bird on a 160 dp green
 * circle (web/src/app/layout/bootScreen.ts). Ben saw a rounded square turn into that circle on his
 * phone (0.18.0-rc.3): Android 12 and later draw a launch icon's background, and clip the icon, in
 * the phone's own icon shape (config_icon_mask), a rounded square on many phones.
 */
public class LaunchScreenTest {

    private static final String RES = "src/main/res/";

    /** The size the system gives a launch icon with no background, and its drawable 1.5 times that. */
    private static final double ICON_DP = 192;
    private static final double DRAWABLE_DP = ICON_DP * 1.5;

    /** No icon background, so nothing on the launch screen takes the phone's icon shape. */
    @Test
    public void theLaunchScreenHasNoIconBackground() throws Exception {
        Element theme = style("values", "AppTheme.NoActionBarLaunch");
        assertEquals("LaunchScreenBase", theme.getAttribute("parent"));
        for (String values : new String[] {"values", "values-v33"}) {
            Element base = style(values, "LaunchScreenBase");
            assertEquals(values, "Theme.SplashScreen", base.getAttribute("parent"));
            assertNoIconBackground(base);
        }
        assertNoIconBackground(theme);
        assertEquals("@drawable/ic_launch_mark", item(theme, "windowSplashScreenAnimatedIcon"));
    }

    /**
     * The bird on every launch screen from Android 13, even when whatever opens the app asks for a
     * plain one (the background alone until the page paints).
     */
    @Test
    public void theLaunchScreenShowsTheIconOnEveryStart() throws Exception {
        assertEquals("icon_preferred", item(style("values-v33", "LaunchScreenBase"), "android:windowSplashScreenBehavior"));
    }

    private static void assertNoIconBackground(Element style) {
        NodeList items = style.getElementsByTagName("item");
        for (int i = 0; i < items.getLength(); i++) {
            String name = ((Element) items.item(i)).getAttribute("name");
            assertFalse(name, name.contains("IconBackground"));
        }
    }

    /**
     * The icon draws its own circle in the icon's green, 160 dp across, as big as the page's, and
     * small enough to sit inside any icon shape the system clips it to (192 dp).
     */
    @Test
    public void theLaunchIconDrawsThePagesCircle() throws Exception {
        Document mark = xml(RES + "drawable/ic_launch_mark.xml");
        Element vector = mark.getDocumentElement();
        double viewport = Double.parseDouble(vector.getAttribute("android:viewportWidth"));
        Element scaled = (Element) vector.getElementsByTagName("group").item(0);
        assertEquals("54", scaled.getAttribute("android:pivotX"));
        assertEquals("54", scaled.getAttribute("android:pivotY"));
        double scale = Double.parseDouble(scaled.getAttribute("android:scaleX"));
        assertEquals(scale, Double.parseDouble(scaled.getAttribute("android:scaleY")), 0);

        Element circle = firstChild(scaled, "path");
        assertEquals("@color/ic_launcher_background", circle.getAttribute("android:fillColor"));
        // A circle of radius 36 around the middle of the 108: two half arcs from top to bottom.
        assertEquals("M54,18 A36,36 0 1 1 54,90 A36,36 0 1 1 54,18 Z", circle.getAttribute("android:pathData"));

        double circleDp = 72 * scale / viewport * DRAWABLE_DP;
        assertEquals(160, circleDp, 0.5);
        assertTrue(circleDp < ICON_DP);
    }

    /** The bird on it is the launcher icon's, kept the same when the icon changes. */
    @Test
    public void theLaunchIconsBirdIsTheLauncherIcons() throws Exception {
        String launcher = read(RES + "drawable/ic_launcher_foreground.xml");
        String mark = read(RES + "drawable/ic_launch_mark.xml");
        String bird = launcher.substring(launcher.indexOf("<group"), launcher.lastIndexOf("</vector>"));
        assertTrue(squeezed(mark).contains(squeezed(bird)));
    }

    private static String read(String path) throws Exception {
        return new String(Files.readAllBytes(new File(path).toPath()), StandardCharsets.UTF_8);
    }

    private static String squeezed(String text) {
        return text.replaceAll("\\s+", " ").trim();
    }

    private static Element style(String values, String name) throws Exception {
        NodeList styles = xml(RES + values + "/styles.xml").getElementsByTagName("style");
        for (int i = 0; i < styles.getLength(); i++) {
            Element style = (Element) styles.item(i);
            if (name.equals(style.getAttribute("name"))) return style;
        }
        throw new AssertionError("no style " + name);
    }

    private static String item(Element style, String name) {
        NodeList items = style.getElementsByTagName("item");
        for (int i = 0; i < items.getLength(); i++) {
            Element item = (Element) items.item(i);
            if (name.equals(item.getAttribute("name"))) return item.getTextContent().trim();
        }
        return null;
    }

    private static Element firstChild(Element parent, String tag) {
        for (org.w3c.dom.Node node = parent.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (node instanceof Element && tag.equals(node.getNodeName())) return (Element) node;
        }
        assertNotNull("no " + tag, null);
        return null;
    }

    private static Document xml(String path) throws Exception {
        File file = new File(path);
        assertTrue(file.getAbsolutePath(), file.isFile());
        return DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file);
    }
}
