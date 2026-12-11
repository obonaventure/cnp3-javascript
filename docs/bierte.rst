BIER-TE: Tree Engineering
=========================

BIER-TE (RFC 9262) keeps the BitString of BIER but a bit is now an *adjacency*, a way of leaving a router: the small numbers along the links are the bits of the two directions of each link, and each
router with PCs has a local_decap bit. A controller chooses the tree of a flow (source, group) and installs its BitString in the first router (the BFIR); the routers only look at the bits of their own
adjacencies and do not use the unicast routing. Show the tree, then click a link and use *Toggle the link in the tree* to engineer it. After a link failure or a change of the members the installed
tree does not follow: use *Controller: recompute the tree*.

.. protodemo:: bierte

   Interactive BIER-TE simulation (available in the HTML version).
