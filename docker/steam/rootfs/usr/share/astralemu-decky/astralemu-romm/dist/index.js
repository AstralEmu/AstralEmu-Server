// "Retour \u00e0 RomM" in Steam's own menu, for the streamed gaming session.
// A Decky plugin: it patches the Gamepad UI menu the same way EmuDeck's Retro
// Library does, and opens the RomM front door (the nginx of the stack) in
// Steam's browser. No RomM code is involved.
(function (deckyFrontendLib, react) {
    'use strict';

    const pluginName = "AstralEmu";
    const getReactTree = () => deckyFrontendLib.getReactRoot(document.getElementById("root"));

    const logN = (name, ...args) => {
        console.log("%c " + pluginName + " %c " + name + " %c",
            "background: #7627D3; color: #E5E1EA;", "background: #AF70F9; color: black;",
            "background: transparent;", ...args);
    };

    const PluginIcon = ({ size, style }) => react.createElement("svg", {
        width: size, height: size, style: style, viewBox: "0 0 24 24",
        fill: "currentColor", xmlns: "http://www.w3.org/2000/svg"
    }, react.createElement("path", {
        d: "M3 5a2 2 0 0 1 2-2h9l5 5v3h-2V9h-4V5H5v14h4v2H5a2 2 0 0 1-2-2V5Zm11 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6Zm7 3-3-3v2h-3v2h3v2l3-3Z"
    }));

    let pluginApi = null;

    const fetchUrl = () => (pluginApi && pluginApi.callPluginMethod
        ? pluginApi.callPluginMethod("get_url", {})
        : Promise.resolve({ result: "http://127.0.0.1:8081/" }))
        .then((response) => (response && response.result) || "http://127.0.0.1:8081/")
        .catch(() => "http://127.0.0.1:8081/");

    const openRomM = () => {
        fetchUrl().then((url) => {
            // Gamepad UI intercepts window.open and shows the page in Steam's
            // own browser overlay, so the streamed session stays in front.
            window.open(url, "_blank");
        });
    };

    const MenuItemWrapper = ({ MenuItemComponent, label, useIconAsProp, ...props }) => {
        react.useState(false);
        props[useIconAsProp ? "icon" : "children"] = react.createElement(PluginIcon, null);
        return react.createElement(MenuItemComponent, { label: label, ...props });
    };

    const patchMenu = () => {
        const menuNode = deckyFrontendLib.findInReactTree(getReactTree(),
            (node) => node?.memoizedProps?.navID == "MainNavMenuContainer");
        if (!menuNode || !menuNode.return?.type) {
            logN("Menu Patch", "main menu root not found: Valve may have changed it");
            return () => { };
        }
        const orig = menuNode.return.type;
        let patchedInnerMenu;
        const menuWrapper = (props) => {
            const ret = orig(props);
            if (!ret?.props?.children?.props?.children?.[0]?.type) {
                logN("Menu Patch", "menu items not at the expected place: skipped");
                return ret;
            }
            if (patchedInnerMenu) {
                ret.props.children.props.children[0].type = patchedInnerMenu;
            } else {
                deckyFrontendLib.afterPatch(ret.props.children.props.children[0], "type", (_, inner) => {
                    const isMenuItemElt = (e) => e.props?.label && e.props.onFocus && e.type?.toString;
                    const menuItems = deckyFrontendLib.findInReactTree(inner,
                        (node) => Array.isArray(node) && node.some(isMenuItemElt));
                    if (!menuItems) {
                        logN("Menu Patch", "no menu items to extend");
                        return inner;
                    }
                    if (menuItems.some((item) => item?.props?.label === "Retour \u00e0 RomM")) {
                        return inner;
                    }
                    const menuItem = menuItems.find(isMenuItemElt);
                    const newItem = react.createElement(MenuItemWrapper, {
                        key: "astralemu-romm",
                        label: "Retour \u00e0 RomM",
                        onFocus: menuItem.props.onFocus,
                        onClick: openRomM,
                        useIconAsProp: !!menuItem.props.icon,
                        MenuItemComponent: menuItem.type
                    });
                    menuItems.push(newItem);
                    logN("Menu Patch", "Retour \u00e0 RomM added to the Steam menu");
                    return inner;
                });
                patchedInnerMenu = ret.props.children.props.children[0].type;
            }
            return ret;
        };
        menuNode.return.type = menuWrapper;
        if (menuNode.return.alternate) {
            menuNode.return.alternate.type = menuNode.return.type;
        }
        return () => {
            menuNode.return.type = orig;
            if (menuNode.return.alternate) {
                menuNode.return.alternate.type = orig;
            }
        };
    };

    const Content = () => react.createElement(react.Fragment, null,
        react.createElement(deckyFrontendLib.PanelSection, { title: "RomM" },
            react.createElement(deckyFrontendLib.PanelSectionRow, null,
                react.createElement(deckyFrontendLib.ButtonItem, {
                    layout: "below",
                    onClick: () => { deckyFrontendLib.Router.CloseSideMenus(); openRomM(); }
                }, "Ouvrir RomM"))));

    const index = deckyFrontendLib.definePlugin((api) => {
        pluginApi = api;
        const unpatchMenu = patchMenu();
        return {
            name: pluginName,
            titleView: react.createElement("div", { className: "title" }, "AstralEmu"),
            content: react.createElement(Content, null),
            icon: react.createElement(PluginIcon, { size: 24 }),
            onDismount() {
                unpatchMenu();
            }
        };
    });

    return index;
})(DFL, SP_REACT);
